"""The shared expression grammar: tokens, nodes, limits and the cross-field graph rules
(spec D7.1, D7.4; automations D8, section 2).

One language serves the sheet computed columns and the calculated fields. A
hand-written recursive-descent parser builds an allowlisted tree; nothing is computed
here. The caller brings the vocabulary: a ``resolve`` callable that turns a ``{…}``
reference into a node (sheets name column keys; fields name field ids and link
paths) and the set of allowed functions (sheets take ``SUM AVERAGE MIN MAX ROUND``;
fields add ``COUNT``, and only that set accepts link paths). The editor form uses
the organization's separators; the stored form uses ``.`` and ``,``. Limits hold
while parsing: the length first, then the nesting depth and the node count as the
tree grows, so a hostile expression is refused before it costs recursion or memory.
Across references, :func:`check_graph` refuses a loop, a chain deeper than ten
fields or an expanded size above 2,000 nodes, so one save cannot make every read
build a huge expression.
"""

import re
from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

# The typed form is bounded for people; the stored form (ids, spaces around
# operators) may be twice as long, and reads and saves share this bound (B10 review
# B1). ``openview/worksheets/structure.py`` holds the same number for the sheet
# request schema; keep the two equal.
MAX_EXPRESSION_CHARACTERS = 1_000
MAX_STORED_CHARACTERS = 2 * MAX_EXPRESSION_CHARACTERS
# Digits a number may carry on each side of the point when it is saved (B10 review U1).
MAX_LITERAL_DIGITS = 38
MAX_NODES = 100
MAX_DEPTH = 20
MAX_CHAIN = 10
MAX_EXPANDED_NODES = 2_000
MAX_ARGUMENTS = 50

Function = Literal["SUM", "AVERAGE", "MIN", "MAX", "ROUND", "COUNT", "DAYS", "TODAY"]
Operator = Literal["+", "-", "*", "/"]
SHEET_FUNCTIONS: frozenset[Function] = frozenset({"SUM", "AVERAGE", "MIN", "MAX", "ROUND"})
FIELD_FUNCTIONS: frozenset[Function] = SHEET_FUNCTIONS | {"COUNT"}
TIME_FUNCTIONS: frozenset[Function] = frozenset({"DAYS", "TODAY"})
FORMULA_FUNCTIONS: frozenset[Function] = FIELD_FUNCTIONS | TIME_FUNCTIONS
_OPERATORS: dict[str, Operator] = {"+": "+", "-": "-", "*": "*", "/": "/"}
_LISTED_FUNCTIONS: tuple[Function, ...] = (
    "SUM", "AVERAGE", "MIN", "MAX", "ROUND", "COUNT", "DAYS", "TODAY"
)
_ALL_FUNCTIONS: dict[str, Function] = {name: name for name in _LISTED_FUNCTIONS}
_UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
_STORED_FIELD = re.compile(r"f:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")


class ExpressionError(Exception):
    """A refused expression: the reference key, a reason code and a message for people."""

    def __init__(self, key: str, reason: str, message: str) -> None:
        super().__init__(message)
        self.key, self.reason, self.message = key, reason, message


@dataclass(frozen=True)
class Number:
    text: str  # canonical digits with "." as the decimal mark

    @property
    def value(self) -> Decimal:
        return Decimal(self.text)


@dataclass(frozen=True)
class Ref:
    key: str


@dataclass(frozen=True)
class PathRef(Ref):
    """A reference read through a link: ``{l:<link uuid>:in:<field uuid>}``,
    ``{l:<link uuid>:out:<field uuid>}`` or ``{l:<link uuid>:in}`` (a COUNT). A kind of
    :class:`Ref`, so every tree that holds a reference holds it; the inherited ``key``
    is the link id, and ``paths.FieldResolver`` owns what it means."""

    direction: Literal["in", "out"]
    field: str | None = None

    @property
    def link(self) -> str:
        return self.key


@dataclass(frozen=True)
class Negate:
    operand: "Node"


@dataclass(frozen=True)
class Binary:
    operator: Operator
    left: "Node"
    right: "Node"


@dataclass(frozen=True)
class Call:
    function: Function
    arguments: tuple["Node", ...]


# A PathRef is a Ref, so a link path is a Node too; a field tree may hold one.
Node = Number | Ref | Negate | Binary | Call


@dataclass(frozen=True)
class Parsed:
    node: Node
    node_count: int


class _Refused(Exception):
    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason, self.message = reason, message


@dataclass(frozen=True)
class _Token:
    kind: Literal["number", "ref", "word", "op", "open", "close", "separator", "end"]
    text: str


def _is_ascii_digit(char: str) -> bool:
    return char.isascii() and char.isdigit()


def _tokens(text: str, decimal_mark: str, stored: bool) -> Iterator[_Token]:
    """``stored`` reads the canonical form only: ``.`` in numbers, ``,`` between values."""

    separators = "," if stored else (";" if decimal_mark == "," else ",;")
    marks = "." if stored else (",." if decimal_mark == "," else ".")
    index = 0
    while index < len(text):
        char = text[index]
        if char.isspace():
            index += 1
        elif _is_ascii_digit(char):
            end = index
            while end < len(text) and _is_ascii_digit(text[end]):
                end += 1
            if end + 1 < len(text) and text[end] in marks and _is_ascii_digit(text[end + 1]):
                end += 1
                while end < len(text) and _is_ascii_digit(text[end]):
                    end += 1
            yield _Token("number", text[index:end].replace(",", "."))
            index = end
        elif char == "{":
            end = text.find("}", index)
            if end < 0:
                raise _Refused("syntax", "a reference is missing its closing }")
            yield _Token("ref", text[index + 1:end])
            index = end + 1
        elif char.isalpha() or char == "_":
            end = index
            while end < len(text) and (text[end].isalnum() or text[end] == "_"):
                end += 1
            yield _Token("word", text[index:end])
            index = end
        elif char in "+-*/":
            yield _Token("op", char)
            index += 1
        elif char in "()":
            yield _Token("open" if char == "(" else "close", char)
            index += 1
        elif char in separators:
            yield _Token("separator", char)
            index += 1
        else:
            raise _Refused("syntax", f"{char!r} is not allowed")
    yield _Token("end", "")


def _listed(functions: Collection[str]) -> str:
    """The allowed functions as people read them, in a stable order."""

    names = [item for item in _LISTED_FUNCTIONS if item in functions]
    if len(names) > 1:
        return f"{', '.join(names[:-1])} or {names[-1]}"
    return names[0] if names else "the supported functions"


class _Parser:
    def __init__(self, text: str, decimal_mark: str, resolve: Callable[[str], Ref],
                 functions: Collection[str], *, stored: bool, saving: bool) -> None:
        self.tokens = list(_tokens(text, decimal_mark, stored))
        self.saving = saving
        self.position = 0
        self.depth = 0
        self.nodes = 0
        self.resolve = resolve
        self.functions = functions
        # The field function set (the one that adds COUNT) is the only one that reads
        # through links; the sheet set refuses both COUNT and paths (automations D8).
        self.paths = "COUNT" in functions

    def peek(self) -> _Token:
        return self.tokens[self.position]

    def take(self) -> _Token:
        token = self.tokens[self.position]
        self.position += 1
        return token

    def counted[N: Node](self, node: N) -> N:
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise _Refused("too_many_nodes", f"use at most {MAX_NODES} numbers, columns "
                                             "and operations")
        return node

    def nested(self) -> None:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise _Refused("too_deep", f"nest at most {MAX_DEPTH} levels")

    def parse(self) -> Parsed:
        node = self.expression()
        if self.peek().kind != "end":
            raise _Refused("syntax", f"unexpected {self.peek().text or 'end'}")
        _reject_today_outside_days(node)
        return Parsed(node, self.nodes)

    def expression(self) -> Node:
        node = self.term()
        while self.peek().kind == "op" and self.peek().text in "+-":
            operator = _OPERATORS[self.take().text]
            node = self.counted(Binary(operator, node, self.term()))
        return node

    def term(self) -> Node:
        node = self.unary()
        while self.peek().kind == "op" and self.peek().text in "*/":
            operator = _OPERATORS[self.take().text]
            node = self.counted(Binary(operator, node, self.unary()))
        return node

    def unary(self) -> Node:
        if self.peek().kind == "op" and self.peek().text == "-":
            self.take()
            self.nested()
            node = self.counted(Negate(self.unary()))
            self.depth -= 1
            return node
        return self.primary()

    def primary(self) -> Node:
        token = self.take()
        if token.kind == "number":
            whole, _point, fraction = token.text.partition(".")
            if self.saving and max(len(whole), len(fraction)) > MAX_LITERAL_DIGITS:
                raise _Refused("number_too_large", f"use at most {MAX_LITERAL_DIGITS} "
                                                   "digits before and after the point")
            return self.counted(Number(token.text))
        if token.kind == "ref":
            node = self.resolve(token.text)
            if isinstance(node, PathRef) and not self.paths:
                raise _Refused("path_not_supported",
                               "this expression does not read through links")
            return self.counted(node)
        if token.kind == "open":
            self.nested()
            inner = self.expression()
            self.expect("close", "a ( is missing its )")
            self.depth -= 1
            return inner
        if token.kind == "word":
            if self.peek().kind == "open":
                return self.call(token.text)
            if _CELL_REFERENCE.fullmatch(token.text):
                raise _Refused("cell_reference", f"cell references such as {token.text} "
                                                 "are not supported; name a column in "
                                                 "braces")
            raise _Refused("bare_name", f"{token.text} is not a function; put names in "
                                        "braces, such as {Quiz 1}")
        raise _Refused("syntax", f"unexpected {token.text or 'end'}")

    def expect(self, kind: str, message: str) -> None:
        if self.take().kind != kind:
            raise _Refused("syntax", message)

    def call(self, word: str) -> Node:
        name = _ALL_FUNCTIONS.get(word.upper())
        if name is None or name not in self.functions:
            raise _Refused("unknown_function", f"{word} is not supported; use "
                                               f"{_listed(self.functions)}")
        self.take()  # (
        self.nested()
        self.counted(Call(name, ()))
        arguments: list[Node] = []
        if self.peek().kind != "close":
            arguments.append(self.expression())
            while self.peek().kind == "separator":
                self.take()
                arguments.append(self.expression())
        self.expect("close", f"{name}( is missing its )")
        self.depth -= 1
        if name == "ROUND":
            if len(arguments) != 2:
                raise _Refused("arguments", "ROUND takes a value and a number of places")
            places = arguments[1]
            if not (isinstance(places, Number) and _is_ascii_digit(places.text)
                    and int(places.text) <= 10):
                raise _Refused("round_places", "ROUND needs a whole number of places "
                                                "from 0 to 10")
        elif name == "COUNT":
            if len(arguments) != 1:
                raise _Refused("arguments",
                               "COUNT takes one link, such as COUNT({Paylists})")
        elif name == "TODAY":
            if arguments:
                raise _Refused("arguments", "TODAY takes no arguments")
        elif name == "DAYS":
            if len(arguments) != 2:
                raise _Refused("arguments", "DAYS takes two dates")
            if not all(_is_days_arg(arg) for arg in arguments):
                raise _Refused("days_needs_dates",
                               "DAYS takes date fields of this record or TODAY()")
        elif not 1 <= len(arguments) <= MAX_ARGUMENTS:
            raise _Refused("arguments", f"{name} takes 1 to {MAX_ARGUMENTS} values")
        return Call(name, tuple(arguments))


def _is_days_arg(node: Node) -> bool:
    return (isinstance(node, Ref) and not isinstance(node, PathRef)) or (
        isinstance(node, Call) and node.function == "TODAY"
    )


def _reject_today_outside_days(node: Node) -> None:
    if isinstance(node, Negate):
        _reject_today_outside_days(node.operand)
    elif isinstance(node, Binary):
        _reject_today_outside_days(node.left)
        _reject_today_outside_days(node.right)
    elif isinstance(node, Call) and node.function != "DAYS":
        if node.function == "TODAY":
            raise _Refused("today_outside_days", "TODAY() works only inside DAYS()")
        for argument in node.arguments:
            _reject_today_outside_days(argument)


_CELL_REFERENCE = re.compile(r"[A-Za-z]{1,3}[0-9]+")


def parse(text: str, resolve: Callable[[str], Ref], *, functions: Collection[str],
          decimal_mark: str = ".", stored: bool = False, saving: bool = True) -> Parsed:
    """One expression in the editor form, or the stored form with ``stored=True``.

    ``resolve`` turns a ``{…}`` name into a :class:`Ref` (or a :class:`PathRef`, when
    the function set accepts link paths) and raises :class:`ExpressionError` for a name
    it does not know; ``functions`` is the allowed set.
    """

    limit = MAX_STORED_CHARACTERS if stored else MAX_EXPRESSION_CHARACTERS
    if len(text) > limit:
        raise ExpressionError("", "too_long",
                              f"use at most {MAX_EXPRESSION_CHARACTERS:,} characters")
    if not text.strip():
        raise ExpressionError("", "syntax", "enter an expression")
    parser: _Parser
    try:
        parser = _Parser(text, decimal_mark, resolve, functions, stored=stored, saving=saving)
        return parser.parse()
    except _Refused as refused:
        raise ExpressionError("", refused.reason, refused.message) from refused


def _stored_reference(text: str) -> Ref:
    """A stored id, read back with no field catalogue (the save checked the ids)."""

    if _STORED_FIELD.fullmatch(text):
        return Ref(text)
    if text.startswith("l:"):
        parts = text[2:].split(":")
        if len(parts) == 2 and parts[1] == "in" and _UUID.fullmatch(parts[0]):
            return PathRef(parts[0], "in", None)
        if (len(parts) == 3 and parts[1] in ("in", "out")
                and _UUID.fullmatch(parts[0]) and _UUID.fullmatch(parts[2])):
            if parts[1] == "in":
                return PathRef(parts[0], "in", parts[2])
            return PathRef(parts[0], "out", parts[2])
    raise ExpressionError("", "unknown_column",
                          f"the stored form names no field or link {{{text}}}")


def parse_stored(text: str, *, functions: Collection[str] = FORMULA_FUNCTIONS) -> Parsed:
    """A stored field expression, read back for a request: ids only, canonical
    separators, no field catalogue (the structure that holds it was checked on save)."""

    return parse(text, _stored_reference, functions=functions, stored=True, saving=False)


_PRECEDENCE: dict[Operator, int] = {"+": 1, "-": 1, "*": 2, "/": 2}


def stored_text(node: Node) -> str:
    """The canonical text of a tree, with brackets only where the tree needs them."""

    if isinstance(node, Number):
        return node.text
    if isinstance(node, PathRef):
        if node.field is None:
            if node.direction != "in":
                raise ValueError("a link that points out must name a field")
            return f"{{l:{node.key}:in}}"
        return f"{{l:{node.key}:{node.direction}:{node.field}}}"
    if isinstance(node, Ref):
        return f"{{{node.key}}}"
    if isinstance(node, Negate):
        inner = stored_text(node.operand)
        return f"-({inner})" if isinstance(node.operand, Binary) else f"-{inner}"
    if isinstance(node, Call):
        return f"{node.function}({', '.join(stored_text(item) for item in node.arguments)})"
    level = _PRECEDENCE[node.operator]
    left, right = stored_text(node.left), stored_text(node.right)
    if isinstance(node.left, Binary) and _PRECEDENCE[node.left.operator] < level:
        left = f"({left})"
    if isinstance(node.right, Binary) and _PRECEDENCE[node.right.operator] <= level:
        right = f"({right})"
    return f"{left} {node.operator} {right}"


def renamed(node: Node, keys: Mapping[str, str]) -> Node:
    """The same tree reading ``keys[old]`` wherever it read ``old`` (copies, templates)."""

    if isinstance(node, PathRef):
        return node  # a link path holds ids; a rename changes nothing
    if isinstance(node, Ref):
        return Ref(keys.get(node.key, node.key))
    if isinstance(node, Negate):
        return Negate(renamed(node.operand, keys))
    if isinstance(node, Binary):
        return Binary(node.operator, renamed(node.left, keys), renamed(node.right, keys))
    if isinstance(node, Call):
        return Call(node.function, tuple(renamed(item, keys) for item in node.arguments))
    return node


def references(node: Node) -> list[str]:
    """Every reference key the tree reads, once per occurrence.

    A link path reads another record's field, not this record's, so it lists nothing
    here; its field is checked against the module's catalogue when the path is used.
    """

    if isinstance(node, PathRef):
        return []
    if isinstance(node, Ref):
        return [node.key]
    if isinstance(node, Negate):
        return references(node.operand)
    if isinstance(node, Binary):
        return references(node.left) + references(node.right)
    if isinstance(node, Call):
        return [key for item in node.arguments for key in references(item)]
    return []


def path_refs(node: Node) -> list[PathRef]:
    """Every link path that the tree reads."""

    found: list[PathRef] = []
    if isinstance(node, PathRef):
        found.append(node)
    elif isinstance(node, Negate):
        found.extend(path_refs(node.operand))
    elif isinstance(node, Binary):
        found.extend(path_refs(node.left))
        found.extend(path_refs(node.right))
    elif isinstance(node, Call):
        for argument in node.arguments:
            found.extend(path_refs(argument))
    return found


def check_graph(parsed: Mapping[str, Parsed], names: Mapping[str, str]) -> None:
    """Loops, the chain depth and the expanded size, each named by its field (D8)."""

    state: dict[str, int] = {}  # 1 visiting, 2 done
    depth: dict[str, int] = {}
    expanded: dict[str, int] = {}

    def visit(key: str, path: list[str]) -> None:
        if state.get(key) == 2:
            return
        if state.get(key) == 1:
            cycle = list(dict.fromkeys(path[path.index(key):]))
            raise ExpressionError(key, "loop", f"{names[key]}: the fields "
                                  f"{', '.join(names[item] for item in cycle)} use each "
                                  "other")
        state[key] = 1
        computed = [ref for ref in references(parsed[key].node) if ref in parsed]
        for ref in dict.fromkeys(computed):
            visit(ref, [*path, ref])
        depth[key] = 1 + max((depth[ref] for ref in computed), default=0)
        if depth[key] > MAX_CHAIN:
            raise ExpressionError(key, "chain_too_deep", f"{names[key]}: at most "
                                  f"{MAX_CHAIN} fields can build on each other")
        size = parsed[key].node_count + sum(expanded[ref] - 1 for ref in computed)
        if size > MAX_EXPANDED_NODES:
            raise ExpressionError(key, "too_large", f"{names[key]}: with the fields it "
                                  f"uses, the expression is above "
                                  f"{MAX_EXPANDED_NODES:,} parts")
        expanded[key] = size
        state[key] = 2

    for key in parsed:
        visit(key, [key])
