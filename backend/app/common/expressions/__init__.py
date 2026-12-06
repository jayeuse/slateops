"""The shared expression grammar, link paths and evaluator (automations D8, section 2).

Sheets and calculated fields parse the same language. Import from the modules:
``grammar`` (tokens, nodes, limits, ``parse``, ``parse_stored``, ``check_graph``),
``paths`` (``PathRef``, the field resolver, ``validate_paths``) and ``evaluate``
(the Decimal evaluator).
"""
