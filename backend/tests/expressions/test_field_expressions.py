"""U1 shared expressions: the grammar, the stored form and its limits (D8, AC-3, AC-6).

D8 moves the sheet grammar to ``app.common.expressions`` so one language serves formulas,
rollups and the sheets. AC-3 needs a formula such as Take-home pay = {Salary} - {Tax} to
store and read back; AC-6 needs the rollup shapes. This file pins what the parser does
alone: the editor form, the stored form with ids, precedence, renames, the sheet limits
and the cross-field graph rules. Link paths and the evaluator have their own files.

The graph entry point ``check_graph(parsed, names)`` carries the sheet ``_graph`` rules
(no loop, chain at most 10, expanded size at most 2,000 nodes); the sheet module may
keep a ``_graph`` alias for it.
"""

from pathlib import Path

import pytest

from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    MAX_CHAIN,
    MAX_DEPTH,
    MAX_EXPANDED_NODES,
    MAX_NODES,
    SHEET_FUNCTIONS,
    Binary,
    ExpressionError,
    Number,
    Parsed,
    Ref,
    check_graph,
    parse,
    parse_stored,
    references,
    renamed,
    stored_text,
)
from tests.expressions.support import (
    BUDGET,
    SALARY,
    TAX,
    field_key,
    formula_resolver,
)


def _stored(expression: str) -> str:
    return stored_text(parse(expression, formula_resolver(),
                             functions=FIELD_FUNCTIONS).node)


def test_the_function_sets_are_the_sheet_functions_plus_count() -> None:
    assert SHEET_FUNCTIONS == frozenset({"SUM", "AVERAGE", "MIN", "MAX", "ROUND"})
    assert FIELD_FUNCTIONS == SHEET_FUNCTIONS | {"COUNT"}


def test_the_shared_limits_are_the_sheet_limits() -> None:
    assert (MAX_NODES, MAX_DEPTH) == (100, 20)
    assert (MAX_CHAIN, MAX_EXPANDED_NODES) == (10, 2_000)


def test_an_editor_formula_stores_field_ids() -> None:
    assert _stored("{Salary} - {Tax}") == f"{{f:{SALARY}}} - {{f:{TAX}}}"


def test_a_stored_formula_reads_back_to_the_same_tree() -> None:
    stored = _stored("{Salary} - {Tax}")
    parsed = parse_stored(stored, functions=FIELD_FUNCTIONS)
    assert parsed.node == Binary("-", Ref(f"f:{SALARY}"), Ref(f"f:{TAX}"))
    assert stored_text(parsed.node) == stored


def test_precedence_groups_without_brackets_the_typing_needed() -> None:
    assert _stored("{Salary} - {Tax} * 2") == f"{{f:{SALARY}}} - {{f:{TAX}}} * 2"
    assert _stored("({Salary} - {Tax}) * 2") == \
        f"({{f:{SALARY}}} - {{f:{TAX}}}) * 2"
    assert _stored("{Salary} - ({Tax} - 1)") == \
        f"{{f:{SALARY}}} - ({{f:{TAX}}} - 1)"


def test_round_is_stored_in_its_canonical_upper_case_form() -> None:
    assert _stored("round({Salary} / 12, 2)") == f"ROUND({{f:{SALARY}}} / 12, 2)"


@pytest.mark.parametrize("nesting", [1, 20])
def test_nesting_up_to_twenty_levels_is_accepted(nesting: int) -> None:
    assert _stored("(" * nesting + "1" + ")" * nesting) == "1"


def test_renaming_a_field_changes_nothing_in_the_stored_form() -> None:
    before = _stored("{Salary} - {Tax}")
    renamed_edit = stored_text(
        parse("{Base salary} - {Deductions}", formula_resolver(renamed=True),
              functions=FIELD_FUNCTIONS).node
    )
    assert renamed_edit == before
    assert stored_text(parse_stored(before, functions=FIELD_FUNCTIONS).node) == before


def test_references_lists_every_occurrence() -> None:
    node = parse("{Salary} + {Salary} - {Tax}", formula_resolver(),
                 functions=FIELD_FUNCTIONS).node
    assert references(node) == [f"f:{SALARY}", f"f:{SALARY}", f"f:{TAX}"]


def test_renamed_maps_field_ids_and_leaves_the_rest_alone() -> None:
    node = parse("{Salary} - {Tax}", formula_resolver(), functions=FIELD_FUNCTIONS).node
    mapped = renamed(node, {f"f:{SALARY}": f"f:{BUDGET}"})
    assert stored_text(mapped) == f"{{f:{BUDGET}}} - {{f:{TAX}}}"


@pytest.mark.parametrize(("expression", "reason"), [
    ("POWER({Salary}, 2)", "unknown_function"),
    ("{Nobody} + 1", "unknown_column"),
    ("Salary + 1", "bare_name"),
    ("{Salary} +", "syntax"),
    ("1" * 1001, "too_long"),
    ("+".join(["1"] * 51), "too_many_nodes"),
    ("(" * 21 + "1" + ")" * 21, "too_deep"),
], ids=lambda value: value[:24] if isinstance(value, str) else value)
def test_an_expression_breaking_a_rule_is_refused_with_its_reason(
    expression: str, reason: str,
) -> None:
    with pytest.raises(ExpressionError) as refused:
        parse(expression, formula_resolver(), functions=FIELD_FUNCTIONS)
    assert refused.value.reason == reason


def test_a_stored_form_may_exceed_the_typed_character_limit() -> None:
    typed = "+".join(["1" * 18] * 50)
    stored = _stored(typed)
    assert (len(typed), len(stored)) == (949, 1_047)
    assert parse_stored(stored, functions=FIELD_FUNCTIONS).node_count == 99


def test_nothing_is_evaluated_through_eval_or_exec() -> None:
    """Section 11: the parser and evaluator walk a fixed node set, never source text."""

    root = Path(__file__).resolve().parents[2]
    for name in ("grammar.py", "paths.py", "evaluate.py"):
        source = (root / "app" / "common" / "expressions" / name).read_text(encoding="utf-8")
        assert "eval(" not in source
        assert "exec(" not in source


def test_a_reference_loop_is_refused_and_names_its_fields() -> None:
    total, bonus = field_key(101), field_key(102)
    parsed = {
        total: Parsed(Binary("+", Ref(bonus), Number("1")), 3),
        bonus: Parsed(Binary("+", Ref(total), Number("1")), 3),
    }
    with pytest.raises(ExpressionError) as refused:
        check_graph(parsed, {total: "Total", bonus: "Bonus"})
    assert refused.value.reason == "loop"
    assert "Total" in refused.value.message
    assert "Bonus" in refused.value.message


def _chain(keys: list[str], base: Ref) -> dict[str, Parsed]:
    """Step 0 reads ``base`` once; each later step reads the one before it."""

    parsed = {keys[0]: Parsed(Binary("+", base, Number("1")), 3)}
    for index in range(1, len(keys)):
        parsed[keys[index]] = Parsed(Binary("+", Ref(keys[index - 1]), Number("1")), 3)
    return parsed


def test_a_chain_of_more_than_ten_fields_is_refused() -> None:
    keys = [field_key(200 + index) for index in range(11)]
    names = {key: f"Step {index}" for index, key in enumerate(keys)}
    parsed = _chain(keys, Ref(field_key(300)))
    assert check_graph({key: parsed[key] for key in keys[:10]}, names) is None
    with pytest.raises(ExpressionError) as refused:
        check_graph(parsed, names)
    assert refused.value.reason == "chain_too_deep"
    assert names[keys[10]] in refused.value.message


def _sum_of(*nodes: Ref) -> Binary:
    """Four references joined by three operators: seven nodes."""

    return Binary("+", Binary("+", Binary("+", nodes[0], nodes[1]), nodes[2]), nodes[3])


def test_an_expanded_size_above_two_thousand_nodes_is_refused() -> None:
    """Each step reads the one before four times: 7, 31, 127, 511, then 2,047."""

    keys = [field_key(400 + index) for index in range(5)]
    names = {key: f"Step {index}" for index, key in enumerate(keys)}
    parsed = {keys[0]: Parsed(_sum_of(*([Ref(field_key(500))] * 4)), 7)}
    for index in range(1, 5):
        parsed[keys[index]] = Parsed(_sum_of(*([Ref(keys[index - 1])] * 4)), 7)
    assert check_graph({key: parsed[key] for key in keys[:4]}, names) is None
    with pytest.raises(ExpressionError) as refused:
        check_graph(parsed, names)
    assert refused.value.reason == "too_large"
    assert names[keys[4]] in refused.value.message


@pytest.mark.parametrize(
    "expression",
    [
        "2²",
        "ROUND(1, ²)",
        "２ + 1",
        "ROUND(1, ２)",
    ],
    ids=["superscript-number", "superscript-round-places", "fullwidth-number", "fullwidth-round"],
)
def test_non_ascii_digits_raise_expression_error(expression: str) -> None:
    """B2b: non-ASCII digits (superscript/fullwidth) must raise ExpressionError, never
    Decimal InvalidOperation or bare ValueError."""

    with pytest.raises(ExpressionError):
        parse(expression, formula_resolver(), functions=FIELD_FUNCTIONS)


def test_shared_parser_accepts_ascii_decimals_and_round() -> None:
    """B2b: ASCII decimals and ROUND places stay accepted by the shared parser."""

    assert _stored("1.5") == "1.5"
    assert _stored("ROUND({Salary}, 2)") == f"ROUND({{f:{SALARY}}}, 2)"
