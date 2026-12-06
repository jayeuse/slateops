"""Link paths: the PathRef placement rules and the editor's field resolver (D8, section 2).

The editor names a field of the record (``{Salary}``), a field through a link
(``{Receivable → Budget}``) or an incoming link alone (``{Paylists}``, for COUNT). A
link shows by its own name or the linked module's name, and as ``<module> via <link
name>`` when two links come from one module. :func:`validate_paths` then refuses a
tree that uses a path outside the place its cardinality allows; a lookup is one
single-valued path as the whole expression, and a multi-valued path is the only
argument of ``SUM``, ``COUNT``, ``MIN`` or ``MAX``.
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from typing import Literal

from app.common.expressions.grammar import (
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    PathRef,
    Ref,
)

Direction = Literal["in", "out"]
_AGGREGATE_FUNCTIONS = frozenset({"SUM", "COUNT", "MIN", "MAX"})


def _fold(text: str) -> str:
    return text.strip().casefold()


@dataclass(frozen=True)
class Field:
    """A field the editor may reference: of the module, or of a linked one."""

    id: str
    name: str
    module_id: str


@dataclass(frozen=True)
class Link:
    """A relationship field between two modules, as the editor offers it."""

    id: str
    name: str
    source_module_id: str
    target_module_id: str
    multiple_targets: bool = False


class FieldResolver:
    """Resolves the editor form of one module's expressions (D8, section 2).

    A bare ``{Salary}`` is a field of the module; ``{Receivable → Budget}`` reads a
    field of the linked module; a bare ``{Paylists}`` is an incoming link, for
    ``COUNT`` (an outgoing link alone names no value, and ``validate_paths`` refuses
    it). Used as the ``resolve`` callable of ``grammar.parse``.
    """

    def __init__(self, module_id: str, fields: Collection[Field], links: Collection[Link],
                 module_names: Mapping[str, str]) -> None:
        self.module_id = module_id
        self.fields = list(fields)
        self.links = list(links)
        self.module_names = dict(module_names)
        self._links_by_id = {link.id: link for link in self.links}

    def __call__(self, text: str) -> Ref:
        name = text.strip()
        if " → " in name:
            link_name, _, field_name = name.partition(" → ")
            link, direction = self._link(link_name)
            field = self._field(field_name, self._linked_module(link, direction))
            if field is None:
                raise ExpressionError("", "unknown_column",
                                      f"{self._display(link, direction)} has no field "
                                      f"{{{field_name.strip()}}}")
            return PathRef(link.id, direction, field.id)
        field = self._field(name, self.module_id)
        if field is not None:
            return Ref(f"f:{field.id}")
        link, direction = self._link(name)
        return PathRef(link.id, direction, None)

    def cardinality(self, path: PathRef) -> Literal["one", "many"]:
        """How many values the path can read: an ``in`` path is always ``many``; an
        ``out`` path is ``many`` only when the link allows several targets."""

        link = self._links_by_id.get(path.link)
        if link is None:
            raise ExpressionError("", "unknown_column", f"the module has no link "
                                                       f"{path.link}")
        if path.direction == "in":
            return "many"
        return "many" if link.multiple_targets else "one"

    def _field(self, name: str, module_id: str) -> Field | None:
        folded = _fold(name)
        for field in self.fields:
            if field.module_id == module_id and _fold(field.name) == folded:
                return field
        return None

    def _link(self, text: str) -> tuple[Link, Direction]:
        """The link a reference names: by the link's name, by ``<module> via <link
        name>`` (two links from one module), or by the linked module's name."""

        name = text.strip()
        for link in self.links:
            if _fold(link.name) == _fold(name):
                return link, self._direction(link)
        if " via " in name:
            module_name, _, link_name = name.partition(" via ")
            for link in self.links:
                if (_fold(link.name) == _fold(link_name)
                        and _fold(self._display(link, self._direction(link)))
                        == _fold(module_name)):
                    return link, self._direction(link)
        matches = [link for link in self.links
                   if _fold(self._display(link, self._direction(link))) == _fold(name)]
        if len(matches) == 1:
            return matches[0], self._direction(matches[0])
        if len(matches) > 1:
            raise ExpressionError("", "unknown_column", f"several links are named {name}; "
                                  f"use '{name} via <link name>'")
        raise ExpressionError("", "unknown_column", f"the module has no field or "
                                                   f"link {{{name}}}")

    def _direction(self, link: Link) -> Direction:
        if link.source_module_id == self.module_id:
            return "out"
        if link.target_module_id == self.module_id:
            return "in"
        raise ExpressionError("", "unknown_column", f"the link {link.name} is not on "
                                                   "this module")

    def _linked_module(self, link: Link, direction: Direction) -> str:
        return link.source_module_id if direction == "in" else link.target_module_id

    def _display(self, link: Link, direction: Direction) -> str:
        """The name the editor shows for the link: the linked module's name."""

        other = self._linked_module(link, direction)
        return self.module_names.get(other, link.name)


def validate_paths(node: Node, resolver: FieldResolver) -> None:
    """Refuse a tree that uses a link path outside the place its cardinality allows.

    A single-valued ``out`` path is a lookup and must be the whole expression; a
    multi-valued path (``in``, or ``out`` with several targets) must be the only
    argument of ``SUM``, ``COUNT``, ``MIN`` or ``MAX``; ``COUNT`` reads an incoming
    link without a field. Any other use raises :class:`ExpressionError` with the
    reason ``path_usage``.
    """

    if isinstance(node, PathRef):
        if node.field is None or resolver.cardinality(node) == "many":
            _refuse_root(node)
        return
    _walk(node, resolver)


def _refuse_root(path: PathRef) -> None:
    if path.field is None:
        raise ExpressionError("", "path_usage", "a link alone is not a value; count it "
                              "with COUNT, or read a field, such as {Paylists → Salary}")
    raise ExpressionError("", "path_usage", "this link can hold several values; put it "
                          "alone inside SUM, COUNT, MIN or MAX")


def _walk(node: Node, resolver: FieldResolver) -> None:
    if isinstance(node, PathRef):
        raise ExpressionError("", "path_usage", "a link path must be the whole "
                              "expression or sit alone inside SUM, COUNT, MIN or MAX")
    if isinstance(node, Negate):
        _walk(node.operand, resolver)
    elif isinstance(node, Binary):
        _walk(node.left, resolver)
        _walk(node.right, resolver)
    elif isinstance(node, Call):
        arguments = node.arguments
        if (node.function in _AGGREGATE_FUNCTIONS and len(arguments) == 1
                and isinstance(arguments[0], PathRef)):
            _check_aggregate(arguments[0], node.function, resolver)
            return
        for argument in arguments:
            _walk(argument, resolver)


def _check_aggregate(path: PathRef, function: str, resolver: FieldResolver) -> None:
    if function == "COUNT":
        if path.field is not None:
            raise ExpressionError("", "path_usage", "COUNT counts linked records and "
                                  "reads no field; use COUNT({Paylists}), or SUM, MIN or "
                                  "MAX to read a field")
        if path.direction != "in":
            raise ExpressionError("", "path_usage", "COUNT counts the records that link "
                                  "to this one, such as COUNT({Paylists}); a link field "
                                  "on this record cannot be counted")
        return
    if path.field is None:
        raise ExpressionError("", "path_usage", "this aggregate reads a field of each "
                              "linked record, such as SUM({Paylists → Salary})")
    if resolver.cardinality(path) != "many":
        raise ExpressionError("", "path_usage", "a single linked value is a lookup and "
                              "must be the whole expression")
