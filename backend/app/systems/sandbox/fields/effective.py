"""The field type every consumer switches on (spec automations-calculated-fields 1.1).

A calculated field stores its own type (``calculated``), but the values it carries are
of its configured ``result_type``. Each consumer that branches on a field type must
branch on the effective type, never on the stored one.
"""

from app.systems.sandbox.fields.models import Field, FieldType

CALCULATED_RESULT_TYPES: dict[str, FieldType] = {
    "number": FieldType.NUMBER,
    "decimal": FieldType.DECIMAL,
    "int": FieldType.INTEGER,
    "text": FieldType.TEXT,
    "date": FieldType.DATE,
    "datetime": FieldType.DATETIME,
    "select": FieldType.SELECT,
    "user": FieldType.USER,
    "boolean": FieldType.BOOLEAN,
}


def effective_type(field: Field) -> FieldType:
    """The type a reader of ``field`` must switch on.

    A calculated field answers its configured ``result_type``, also while it needs
    repair (spec 6). Any other field answers its stored type.
    """

    if field.type == FieldType.CALCULATED:
        return CALCULATED_RESULT_TYPES.get(str(field.config.get("result_type")), FieldType.TEXT)
    return FieldType(field.type)
