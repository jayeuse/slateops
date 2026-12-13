"""U1 shared expressions: link paths and their placement rules (D8, AC-6).

AC-6 needs Remaining = {Budget} - SUM({Paylists → Salary}) and the S2 lookup
{Receivable → Budget}. This file pins how those editor forms become stored ids, when a
path may stand alone, when it must sit inside SUM/COUNT/MIN/MAX, and how the sheet
function set refuses both COUNT and any path.
"""

import pytest

from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    SHEET_FUNCTIONS,
    Call,
    ExpressionError,
    parse,
    parse_stored,
    stored_text,
)
from app.common.expressions.paths import PathRef, validate_paths
from tests.expressions.support import (
    BUDGET,
    LOOKUP_LINK,
    ROLLUP_LINK,
    SALARY,
    lookup_resolver,
    rollup_resolver,
)


def _edit(expression, resolver):
    return parse(expression, resolver, functions=FIELD_FUNCTIONS).node


def test_an_outgoing_path_stores_the_link_and_field_ids() -> None:
    node = _edit("{Receivable → Budget}", lookup_resolver())
    assert node == PathRef(LOOKUP_LINK, "out", BUDGET)
    assert stored_text(node) == f"{{l:{LOOKUP_LINK}:out:{BUDGET}}}"


def test_a_rollup_path_stores_inside_its_function() -> None:
    node = _edit("SUM({Paylists → Salary})", rollup_resolver())
    assert node == Call("SUM", (PathRef(ROLLUP_LINK, "in", SALARY),))
    assert stored_text(node) == f"SUM({{l:{ROLLUP_LINK}:in:{SALARY}}})"


def test_count_reads_a_link_without_a_field() -> None:
    node = _edit("COUNT({Paylists})", rollup_resolver())
    assert node == Call("COUNT", (PathRef(ROLLUP_LINK, "in", None),))
    assert stored_text(node) == f"COUNT({{l:{ROLLUP_LINK}:in}})"


def test_a_stored_path_reads_back_to_the_same_node() -> None:
    stored = f"SUM({{l:{ROLLUP_LINK}:in:{SALARY}}})"
    parsed = parse_stored(stored, functions=FIELD_FUNCTIONS)
    assert parsed.node == Call("SUM", (PathRef(ROLLUP_LINK, "in", SALARY),))
    assert stored_text(parsed.node) == stored
    counted = f"COUNT({{l:{ROLLUP_LINK}:in}})"
    assert parse_stored(counted, functions=FIELD_FUNCTIONS).node == Call(
        "COUNT", (PathRef(ROLLUP_LINK, "in", None),),
    )


def test_cardinality_follows_the_link_multiplicity() -> None:
    assert lookup_resolver().cardinality(PathRef(LOOKUP_LINK, "out", BUDGET)) == "one"
    assert lookup_resolver(multiple_targets=True).cardinality(
        PathRef(LOOKUP_LINK, "out", BUDGET),
    ) == "many"
    assert rollup_resolver().cardinality(PathRef(ROLLUP_LINK, "in", SALARY)) == "many"


def test_a_single_valued_lookup_must_be_the_whole_expression() -> None:
    resolver = lookup_resolver()
    validate_paths(_edit("{Receivable → Budget}", resolver), resolver)
    with pytest.raises(ExpressionError) as refused:
        validate_paths(_edit("{Receivable → Budget} + 1", resolver), resolver)
    assert refused.value.reason == "path_usage"


def test_a_multi_valued_path_needs_an_aggregate_around_it() -> None:
    resolver = lookup_resolver(multiple_targets=True)
    with pytest.raises(ExpressionError) as refused:
        validate_paths(_edit("{Receivable → Budget}", resolver), resolver)
    assert refused.value.reason == "path_usage"
    validate_paths(_edit("SUM({Receivable → Budget})", resolver), resolver)


def test_an_aggregate_refuses_a_multi_valued_path_beside_another_argument() -> None:
    resolver = lookup_resolver(multiple_targets=True)
    with pytest.raises(ExpressionError) as refused:
        validate_paths(_edit("SUM({Receivable → Budget}, 1)", resolver), resolver)
    assert refused.value.reason == "path_usage"


def test_an_incoming_path_is_always_multi_valued() -> None:
    resolver = rollup_resolver()
    with pytest.raises(ExpressionError) as refused:
        validate_paths(PathRef(ROLLUP_LINK, "in", SALARY), resolver)
    assert refused.value.reason == "path_usage"
    validate_paths(_edit("SUM({Paylists → Salary})", resolver), resolver)


def test_the_sheet_function_set_refuses_count() -> None:
    with pytest.raises(ExpressionError) as refused:
        parse("COUNT({Paylists})", rollup_resolver(), functions=SHEET_FUNCTIONS)
    assert refused.value.reason == "unknown_function"


def test_the_sheet_function_set_refuses_a_path() -> None:
    with pytest.raises(ExpressionError) as refused:
        parse("{Receivable → Budget}", lookup_resolver(), functions=SHEET_FUNCTIONS)
    assert refused.value.reason == "path_not_supported"


def test_counting_a_link_on_this_record_says_what_count_can_read() -> None:
    resolver = lookup_resolver(multiple_targets=True)
    with pytest.raises(ExpressionError) as refused:
        validate_paths(_edit("COUNT({Receivable})", resolver), resolver)
    assert refused.value.reason == "path_usage"
    assert "records that link to this one" in refused.value.message
