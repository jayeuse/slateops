"""Status path guard save validation and synchronous evaluation (spec S7, sections 3-4)."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.policy import service as policy_service
from app.systems.access.policy.models import Group
from app.systems.access.policy.scope import effective_levels, manageable_group_clause
from app.systems.access.users.models import User
from app.systems.manage.audit.context import get_audit_context
from app.systems.manage.licensing.editions import Feature
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard, enforced_guard_clause
from app.systems.sandbox.guards.schemas import GuardError, StatusMove

_CACHE = {"Cache-Control": "private, no-store"}
_MAX_MOVES = 50
_MAX_USER_FIELDS = 5
_MAX_GROUPS = 10
_MAX_MESSAGE_CHARS = 300


def _guard_invalid(message: str, *, reason: str) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={"code": "guard_invalid", "message": message, "reason": reason},
        headers=_CACHE,
    )


def _manageable_group_ids(
    db: Session, org_id: UUID, actor: User, group_ids: Sequence[UUID]
) -> list[UUID]:
    if not group_ids:
        return []
    return list(
        db.scalars(
            select(Group.id).where(
                Group.org_id == org_id,
                Group.is_deleted.is_(False),
                Group.id.in_(sorted(set(group_ids))),
                manageable_group_clause(effective_levels(db, actor)),
            )
        ).all()
    )


def _normalize_move(
    raw_move: StatusMove | dict[str, Any],
    option_ids: set[str],
    seen_pairs: set[tuple[str | None, str | None]],
    fields_by_id: Mapping[UUID, Field],
) -> tuple[dict[str, Any], list[UUID]]:
    if isinstance(raw_move, StatusMove):
        move = raw_move
    else:
        try:
            move = StatusMove.model_validate(raw_move)
        except ValidationError:
            raise _guard_invalid("Invalid status move", reason="move_invalid") from None

    from_str = str(move.from_option) if move.from_option is not None else None
    to_str = str(move.to) if move.to is not None else None
    if (from_str is not None and from_str not in option_ids) or (
        to_str is not None and to_str not in option_ids
    ):
        raise _guard_invalid(
            "Status move references an unknown or removed option", reason="move_invalid"
        )
    if from_str == to_str:
        raise _guard_invalid("Status move 'from' and 'to' must be different", reason="move_invalid")
    pair = (from_str, to_str)
    if pair in seen_pairs:
        raise _guard_invalid("Duplicate status move", reason="move_invalid")
    seen_pairs.add(pair)

    if (
        len(move.who.user_field_ids) > _MAX_USER_FIELDS
        or len(move.who.except_user_field_ids) > _MAX_USER_FIELDS
    ):
        raise _guard_invalid(
            "At most 5 User fields are allowed per list", reason="user_field_invalid"
        )
    user_field_ids = list(dict.fromkeys(move.who.user_field_ids))
    except_field_ids = list(dict.fromkeys(move.who.except_user_field_ids))
    for fid in (*user_field_ids, *except_field_ids):
        u_field = fields_by_id.get(fid)
        if u_field is None or u_field.type != FieldType.USER:
            raise _guard_invalid(
                "Status move User fields must be live stored User fields of the module",
                reason="user_field_invalid",
            )
    if from_str is None and (user_field_ids or except_field_ids):
        raise _guard_invalid(
            "Moves from (empty) cannot restrict by User fields", reason="start_person_field"
        )
    if len(move.who.group_ids) > _MAX_GROUPS:
        raise _guard_invalid(
            "At most 10 groups are allowed per move", reason="group_not_manageable"
        )
    group_ids = list(dict.fromkeys(move.who.group_ids))
    normalized = {
        "from": from_str,
        "to": to_str,
        "who": {
            "group_ids": [str(gid) for gid in group_ids],
            "user_field_ids": [str(fid) for fid in user_field_ids],
            "except_user_field_ids": [str(fid) for fid in except_field_ids],
        },
    }
    return normalized, group_ids


def validate_status_path_definition(
    *,
    fields: Sequence[Field],
    conditions: Sequence[Any],
    required_field_id: UUID | None,
    status_field_id: UUID | None,
    moves: Sequence[StatusMove | dict[str, Any]] | None,
    severity: str = "refuse",
    actor: User | None = None,
    db: Session | None = None,
) -> dict[str, Any]:
    """Validate and normalize a ``status_path`` guard definition (spec 4.2)."""

    if severity != "refuse":
        raise _guard_invalid("Status paths must have severity 'refuse'", reason="move_invalid")
    if conditions:
        raise _guard_invalid("Status paths cannot define conditions", reason="move_invalid")
    if required_field_id is not None:
        raise _guard_invalid("Status paths cannot define required_field_id", reason="move_invalid")

    fields_by_id = {f.id: f for f in fields if not f.is_deleted}
    status_field = fields_by_id.get(status_field_id) if status_field_id is not None else None
    if status_field is None or status_field.type != FieldType.SELECT:
        raise _guard_invalid(
            "status_field_id must reference a live stored select field of the module",
            reason="status_field_invalid",
        )
    option_ids = {
        opt["id"]
        for opt in (status_field.config.get("options") or [])
        if isinstance(opt, Mapping) and isinstance(opt.get("id"), str)
    }
    if not moves or len(moves) > _MAX_MOVES:
        raise _guard_invalid(
            "A status path must have between 1 and 50 moves", reason="move_invalid"
        )

    seen_pairs: set[tuple[str | None, str | None]] = set()
    all_group_ids: list[UUID] = []
    normalized_moves: list[dict[str, Any]] = []
    for raw_move in moves:
        normalized, gids = _normalize_move(raw_move, option_ids, seen_pairs, fields_by_id)
        normalized_moves.append(normalized)
        all_group_ids.extend(gids)

    unique_groups = list(dict.fromkeys(all_group_ids))
    if unique_groups:
        if db is None or actor is None:
            raise _guard_invalid(
                "Status path groups must fall inside departments you manage",
                reason="group_not_manageable",
            )
        allowed_groups = set(_manageable_group_ids(db, status_field.org_id, actor, unique_groups))
        if any(gid not in allowed_groups for gid in unique_groups):
            raise _guard_invalid(
                "Status path groups must fall inside departments you manage",
                reason="group_not_manageable",
            )

    default_val = status_field.config.get("defaultValue")
    if default_val is not None and (None, str(default_val)) not in seen_pairs:
        raise _guard_invalid(
            "A move from (empty) to the field's default value is required",
            reason="default_not_allowed",
        )
    return {
        "conditions": [],
        "required_field_id": None,
        "status_field_id": status_field.id,
        "moves": normalized_moves,
    }


def active_module_status_paths(
    db: Session, org_id: UUID, module_ids: Iterable[UUID]
) -> dict[UUID, list[ModuleGuard]]:
    """Load live status paths (including those in repair per SP-D9) grouped by module."""

    unique_ids = sorted(set(module_ids))
    if not unique_ids:
        return {}
    stmt = (
        select(ModuleGuard)
        .where(
            ModuleGuard.org_id == org_id,
            ModuleGuard.module_id.in_(unique_ids),
            ModuleGuard.is_deleted.is_(False),
            ModuleGuard.kind == "status_path",
            enforced_guard_clause(),
        )
        .order_by(ModuleGuard.position, ModuleGuard.id)
    )
    by_module: dict[UUID, list[ModuleGuard]] = {}
    for guard in db.scalars(stmt).all():
        if guard.kind != "status_path" or guard.is_deleted:
            continue
        if not guard.enabled and guard.repair is None:
            continue
        by_module.setdefault(guard.module_id, []).append(guard)
    return by_module


def _norm_val(value: Any) -> str | None:
    return None if value is None or value == "" else str(value)


def _options_map(field: Field | None) -> dict[str, str]:
    raw = field.config.get("options") if field is not None else None
    if not isinstance(raw, list):
        return {}
    return {
        opt["id"]: str(opt["label"])
        for opt in raw
        if isinstance(opt, Mapping) and isinstance(opt.get("id"), str) and "label" in opt
    }


def _option_label(option_id: str | None, options_by_id: Mapping[str, str]) -> str:
    return "(empty)" if option_id is None else options_by_id.get(option_id, "(removed option)")


def _field_label(field_id_str: str, fields_by_id: Mapping[UUID, Field]) -> str:
    try:
        field = fields_by_id.get(UUID(field_id_str))
    except ValueError:
        return "(removed field)"
    return field.name if field is not None and not field.is_deleted else "(removed field)"


def _allowed_moves_suffix(
    old_val: str | None, moves: Sequence[Mapping[str, Any]], options_by_id: Mapping[str, str]
) -> str:
    old_label = _option_label(old_val, options_by_id)
    targets = [
        _option_label(move.get("to"), options_by_id)
        for move in moves
        if isinstance(move, Mapping) and move.get("from") == old_val
    ]
    return f"From {old_label}: {', '.join(targets)}." if targets else f"From {old_label}: no moves."


def _cap_message(prefix: str, suffix: str) -> str:
    full = f"{prefix} {suffix}"
    if len(full) <= _MAX_MESSAGE_CHARS:
        return full
    if len(suffix) > 150:
        suffix = suffix[:148] + "…."
    budget = _MAX_MESSAGE_CHARS - len(suffix) - 2
    if budget <= 0:
        return full[:_MAX_MESSAGE_CHARS]
    return f"{prefix[:budget].rstrip()}… {suffix}"[:_MAX_MESSAGE_CHARS]


def _who_allows(
    who: Mapping[str, Any],
    *,
    person: UUID | None,
    previous_data: Mapping[str, Any] | None,
    get_groups: Callable[[UUID], frozenset[UUID]],
) -> bool:
    group_ids = [str(g) for g in (who.get("group_ids") or [])]
    user_field_ids = [str(f) for f in (who.get("user_field_ids") or [])]
    except_field_ids = [str(f) for f in (who.get("except_user_field_ids") or [])]
    if not group_ids and not user_field_ids and not except_field_ids:
        return True
    if person is None:
        return False
    person_str = str(person)
    if except_field_ids and previous_data is not None:
        if any(_norm_val(previous_data.get(fid)) == person_str for fid in except_field_ids):
            return False
    if not group_ids and not user_field_ids:
        return True
    if group_ids:
        member_groups = get_groups(person)
        for raw_gid in group_ids:
            try:
                if UUID(raw_gid) in member_groups:
                    return True
            except ValueError:
                continue
    if user_field_ids and previous_data is not None:
        if any(_norm_val(previous_data.get(fid)) == person_str for fid in user_field_ids):
            return True
    return False


def _who_refusal_prefix(
    guard_name: str,
    old_val: str | None,
    new_val: str | None,
    who: Mapping[str, Any],
    *,
    person: UUID | None,
    options_by_id: Mapping[str, str],
    fields_by_id: Mapping[UUID, Field],
) -> str:
    old_label = _option_label(old_val, options_by_id)
    new_label = _option_label(new_val, options_by_id)
    if person is None:
        return (
            f"{guard_name}: {old_label} → {new_label} "
            "needs a person; automations cannot make it."
        )
    group_ids = who.get("group_ids") or []
    user_names = [_field_label(str(f), fields_by_id) for f in (who.get("user_field_ids") or [])]
    except_names = [
        _field_label(str(f), fields_by_id) for f in (who.get("except_user_field_ids") or [])
    ]
    positive = ""
    if group_ids and user_names:
        joined = " or ".join(user_names)
        positive = f"only by members of a permitted group or the person in {joined}"
    elif group_ids:
        positive = "only by members of a permitted group"
    elif user_names:
        positive = f"only by the person in {' or '.join(user_names)}"
    if except_names:
        except_clause = f"never the person in {' or '.join(except_names)}"
        who_text = f"{positive}, {except_clause}" if positive else (
            f"never by the person in {' or '.join(except_names)}"
        )
    else:
        who_text = positive
    return f"{guard_name}: {old_label} → {new_label} {who_text}."


def _path_except_field_ids(moves: Sequence[Mapping[str, Any]]) -> list[str]:
    ids: list[str] = []
    for move in moves:
        who = move.get("who") if isinstance(move, Mapping) else None
        if isinstance(who, Mapping):
            raw_ids = who.get("except_user_field_ids") or []
            ids.extend(fid for fid in raw_ids if isinstance(fid, str))
    return list(dict.fromkeys(ids))


def evaluate_status_paths_for_change(
    guards: Sequence[ModuleGuard],
    record: Any,
    *,
    created: bool,
    previous_data: Mapping[str, Any] | None,
    fields_by_id: Mapping[UUID, Field],
    person: UUID | None,
    get_groups: Callable[[UUID], frozenset[UUID]],
) -> list[GuardError]:
    """Evaluate live status paths for one create or edit change (spec 4.3-4.4)."""

    if record.is_deleted or (not created and previous_data is None):
        return []
    errors: list[GuardError] = []
    for guard in guards:
        if guard.kind != "status_path" or guard.is_deleted or guard.status_field_id is None:
            continue
        if not guard.enabled and guard.repair is None:
            continue
        moves = guard.moves or []
        options_by_id = _options_map(fields_by_id.get(guard.status_field_id))
        status_key = str(guard.status_field_id)
        old_val = None if created else _norm_val(
            previous_data.get(status_key) if previous_data is not None else None
        )
        new_val = _norm_val(record.data.get(status_key))
        if old_val != new_val:
            suffix = _allowed_moves_suffix(old_val, moves, options_by_id)
            if guard.repair is not None:
                msg = _cap_message(
                    f"Status path {guard.name} needs repair; ask a department manager.", suffix
                )
                errors.append(GuardError(guard.id, record.id, msg))
                continue
            move = next(
                (
                    m
                    for m in moves
                    if isinstance(m, Mapping)
                    and m.get("from") == old_val
                    and m.get("to") == new_val
                ),
                None,
            )
            if move is None:
                old_lbl = _option_label(old_val, options_by_id)
                new_lbl = _option_label(new_val, options_by_id)
                msg = _cap_message(f"{guard.name}: {old_lbl} → {new_lbl} is not allowed.", suffix)
                errors.append(GuardError(guard.id, record.id, msg))
                continue
            raw_who = move.get("who")
            who: Mapping[str, Any] = raw_who if isinstance(raw_who, Mapping) else {}
            if not _who_allows(
                who,
                person=person,
                previous_data=None if created else previous_data,
                get_groups=get_groups,
            ):
                prefix = _who_refusal_prefix(
                    guard.name,
                    old_val,
                    new_val,
                    who,
                    person=person,
                    options_by_id=options_by_id,
                    fields_by_id=fields_by_id,
                )
                errors.append(GuardError(guard.id, record.id, _cap_message(prefix, suffix)))
                continue
        if not created and previous_data is not None:
            for fid_str in _path_except_field_ids(moves):
                prev_v = _norm_val(previous_data.get(fid_str))
                if prev_v is not None and _norm_val(record.data.get(fid_str)) != prev_v:
                    suffix = _allowed_moves_suffix(old_val, moves, options_by_id)
                    field_label = _field_label(fid_str, fields_by_id)
                    msg = _cap_message(
                        f"{field_label} cannot change after it is set (status path {guard.name}).",
                        suffix,
                    )
                    errors.append(GuardError(guard.id, record.id, msg))
                    break
    return errors


def evaluate_status_paths(
    db: Session,
    org_id: UUID,
    changes: Sequence[Any],
    loaded_fields: Sequence[Field] = (),
) -> list[GuardError]:
    """Evaluate all live status paths across ``changes`` with one cached group lookup."""

    candidates = [
        c
        for c in changes
        if not c.record.is_deleted
        and (getattr(c, "created", False) or getattr(c, "previous_data", None) is not None)
    ]
    if not candidates:
        return []
    from app.systems.sandbox.guards.evaluate import _fields_index_for_modules, has_org_guards

    if not has_org_guards(db, org_id) or not rollups.has_feature(db, Feature.AUTOMATIONS):
        return []
    paths_by_mod = active_module_status_paths(db, org_id, [c.record.module_id for c in candidates])
    if not paths_by_mod:
        return []
    fields_by_mod = _fields_index_for_modules(db, paths_by_mod.keys(), loaded_fields)
    person = get_audit_context(db).performed_by
    group_cache: dict[UUID, frozenset[UUID]] = {}

    def _get_groups(uid: UUID) -> frozenset[UUID]:
        if uid not in group_cache:
            group_cache[uid] = policy_service.live_group_ids(db, uid)
        return group_cache[uid]

    errors: list[GuardError] = []
    for change in candidates:
        mod_paths = paths_by_mod.get(change.record.module_id)
        if not mod_paths:
            continue
        errors.extend(
            evaluate_status_paths_for_change(
                mod_paths,
                change.record,
                created=bool(getattr(change, "created", False)),
                previous_data=getattr(change, "previous_data", None),
                fields_by_id=fields_by_mod.get(change.record.module_id, {}),
                person=person,
                get_groups=_get_groups,
            )
        )
    return errors
