"""Designer-to-publication conversion rules."""

import json
from hashlib import sha256

from app.systems.sandbox.designs.schemas import DesignField, RelationshipDocument
from app.systems.sandbox.fields.models import FieldType
from app.systems.sandbox.fields.validation import field_config


def _field_type(field: DesignField) -> str:
    return {
        "Text": "text",
        "Long text": "long_text",
        "Email": "email",
        "URL": "url",
        "Number": "number",
        "Integer": "int",
        "Date": "date",
        "Date/Time": "datetime",
        "Checkbox": "boolean",
        "Select": "select",
        "User": "user",
    }[field.type]


def _field_key(module_id: str, field_id: str) -> str:
    key = f"field:raw:{len(module_id)}:{module_id}:{field_id}"
    if len(key) <= 1_000:
        return key
    return f"field:hash:{sha256(f'{module_id}\x00{field_id}'.encode()).hexdigest()}"


def relationship_metadata(relationship: RelationshipDocument) -> tuple[bool, bool]:
    return {
        "one-to-one": (False, False),
        "one-to-many": (True, False),
        "many-to-many": (True, True),
    }[relationship.cardinality]


def operational_config(field: DesignField) -> dict[str, object]:
    """Convert the designer contract to the operational field validator contract."""

    config = field.config.model_dump(by_alias=True, exclude={"kind"})
    if field.type in {"Number", "Integer"}:
        converted = {
            "defaultValue": config.get("defaultValue"),
            "minimum": config.get("min"),
            "maximum": config.get("max"),
            "step": config.get("step"),
        }
    elif field.type in {"Text", "Long text", "Email", "URL"}:
        converted = {
            "defaultValue": config.get("defaultValue"),
            "maxLength": config.get("maxLength"),
        }
    elif field.type in {"Date", "Date/Time"}:
        converted = {
            "defaultValue": config.get("defaultValue"),
            "earliest": config.get("earliest"),
            "latest": config.get("latest"),
        }
    elif field.type == "Checkbox":
        converted = {"defaultValue": config.get("defaultValue")}
    elif field.type == "Select":
        converted = {
            "defaultValue": config.get("defaultValue"),
            "options": config.get("options"),
        }
    else:
        converted = {}
    present = {key: value for key, value in converted.items() if value is not None}
    return field_config(FieldType(_field_type(field)), present)


def _digest(value: object) -> str:
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
