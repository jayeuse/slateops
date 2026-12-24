"""board tabs stand alone with optional sync

Upgrade: existing cards join both Kanban and Gantt in place; cards gain the
``in_kanban``, ``in_gantt`` and ``in_calendar`` tabs, optional stages and
ranks, an event link for synced events, and events gain ``in_calendar``.

Downgrade: refuses with RuntimeError once any card or event holds N1 tab
state (an event card, a stage-less or rank-less card, a card in Calendar, or
an event outside Calendar). Before that, it restores the old shape.

Revision ID: b4d98e6f9fc5
Revises: 7c1e5a90b2d4
Create Date: 2026-12-24
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'b4d98e6f9fc5'
down_revision: str | None = '7c1e5a90b2d4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_KIND_COLUMNS = (
    "(kind = 'objective' AND title IS NOT NULL AND length(btrim(title)) > 0 "
    "AND module_id IS NULL AND record_id IS NULL) OR "
    "(kind = 'record' AND title IS NULL AND description IS NULL "
    "AND module_id IS NOT NULL AND record_id IS NOT NULL)"
)
NEW_KIND_COLUMNS = (
    "(kind = 'objective' AND title IS NOT NULL AND length(btrim(title)) > 0 "
    "AND module_id IS NULL AND record_id IS NULL AND event_id IS NULL) OR "
    "(kind = 'record' AND title IS NULL AND description IS NULL "
    "AND module_id IS NOT NULL AND record_id IS NOT NULL AND event_id IS NULL) OR "
    "(kind = 'event' AND title IS NULL AND description IS NULL "
    "AND module_id IS NULL AND record_id IS NULL AND event_id IS NOT NULL "
    "AND start_on IS NULL AND due_on IS NULL AND in_calendar IS FALSE)"
)
KANBAN_PLACEMENT = (
    "(in_kanban IS TRUE AND stage_id IS NOT NULL AND rank IS NOT NULL) OR "
    "(in_kanban IS FALSE AND stage_id IS NULL AND rank IS NULL)"
)
CALENDAR_DATE = "in_calendar IS FALSE OR start_on IS NOT NULL OR due_on IS NOT NULL"
ACTIVE_TAB = (
    "archived_at IS NOT NULL OR is_deleted IS TRUE OR in_kanban IS TRUE "
    "OR in_gantt IS TRUE OR in_calendar IS TRUE"
)
OLD_ACTIVE = "archived_at IS NULL AND is_deleted IS FALSE"
NEW_ACTIVE = "in_kanban IS TRUE AND archived_at IS NULL AND is_deleted IS FALSE"
EVENT_LIVE = "event_id IS NOT NULL AND is_deleted IS FALSE"


def upgrade() -> None:
    op.add_column(
        'board_events',
        sa.Column('in_calendar', sa.Boolean(), server_default=sa.text('true'), nullable=False),
    )
    op.create_unique_constraint(
        'uq_board_events_board_key', 'board_events', ['org_id', 'board_id', 'id']
    )
    op.create_check_constraint(
        'ck_board_events_recurring_in_calendar',
        'board_events',
        "recurrence = 'none' OR in_calendar IS TRUE",
    )

    op.add_column('board_cards', sa.Column('event_id', sa.UUID(), nullable=True))
    op.add_column(
        'board_cards',
        sa.Column('in_kanban', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )
    op.add_column(
        'board_cards',
        sa.Column('in_gantt', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )
    op.add_column(
        'board_cards',
        sa.Column('in_calendar', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )
    op.execute(sa.text("UPDATE public.board_cards SET in_kanban = true, in_gantt = true"))
    op.alter_column('board_cards', 'stage_id', existing_type=sa.UUID(), nullable=True)
    op.alter_column('board_cards', 'rank', existing_type=sa.Integer(), nullable=True)
    op.create_foreign_key(
        'fk_board_cards_event_id_board_events',
        'board_cards',
        'board_events',
        ['org_id', 'board_id', 'event_id'],
        ['org_id', 'board_id', 'id'],
        ondelete='RESTRICT',
    )
    op.create_index('ix_board_cards_event_id', 'board_cards', ['event_id'], unique=False)
    op.create_index(
        'uq_board_cards_board_event_live',
        'board_cards',
        ['board_id', 'event_id'],
        unique=True,
        postgresql_where=sa.text(EVENT_LIVE),
    )

    op.drop_constraint('ck_board_cards_kind', 'board_cards', type_='check')
    op.create_check_constraint(
        'ck_board_cards_kind', 'board_cards', "kind IN ('objective', 'record', 'event')"
    )
    op.drop_constraint('ck_board_cards_kind_columns', 'board_cards', type_='check')
    op.create_check_constraint('ck_board_cards_kind_columns', 'board_cards', NEW_KIND_COLUMNS)
    op.create_check_constraint('ck_board_cards_kanban_placement', 'board_cards', KANBAN_PLACEMENT)
    op.create_check_constraint('ck_board_cards_calendar_date', 'board_cards', CALENDAR_DATE)
    op.create_check_constraint('ck_board_cards_active_tab', 'board_cards', ACTIVE_TAB)

    op.drop_index('uq_board_cards_stage_rank_active', table_name='board_cards')
    op.create_index(
        'uq_board_cards_stage_rank_active',
        'board_cards',
        ['stage_id', 'rank'],
        unique=True,
        postgresql_where=sa.text(NEW_ACTIVE),
    )


def downgrade() -> None:
    connection = op.get_bind()
    n1_data = connection.scalar(
        sa.text(
            """
            SELECT EXISTS (
                SELECT 1 FROM public.board_cards
                 WHERE kind = 'event' OR stage_id IS NULL OR rank IS NULL
                    OR in_gantt IS FALSE OR in_calendar IS TRUE
            ) OR EXISTS (
                SELECT 1 FROM public.board_events WHERE in_calendar IS FALSE
            )
            """
        )
    )
    if n1_data:
        raise RuntimeError(
            "Cannot downgrade: cards or events hold Kanban, Gantt or Calendar tab data"
        )

    op.drop_constraint('ck_board_cards_active_tab', 'board_cards', type_='check')
    op.drop_constraint('ck_board_cards_calendar_date', 'board_cards', type_='check')
    op.drop_constraint('ck_board_cards_kanban_placement', 'board_cards', type_='check')
    op.drop_constraint('ck_board_cards_kind_columns', 'board_cards', type_='check')
    op.drop_constraint('ck_board_cards_kind', 'board_cards', type_='check')
    op.create_check_constraint('ck_board_cards_kind_columns', 'board_cards', OLD_KIND_COLUMNS)
    op.create_check_constraint(
        'ck_board_cards_kind', 'board_cards', "kind IN ('objective', 'record')"
    )

    op.drop_index('uq_board_cards_stage_rank_active', table_name='board_cards')
    op.alter_column('board_cards', 'stage_id', existing_type=sa.UUID(), nullable=False)
    op.alter_column('board_cards', 'rank', existing_type=sa.Integer(), nullable=False)
    op.create_index(
        'uq_board_cards_stage_rank_active',
        'board_cards',
        ['stage_id', 'rank'],
        unique=True,
        postgresql_where=sa.text(OLD_ACTIVE),
    )

    op.drop_index('uq_board_cards_board_event_live', table_name='board_cards')
    op.drop_index('ix_board_cards_event_id', table_name='board_cards')
    op.drop_constraint('fk_board_cards_event_id_board_events', 'board_cards', type_='foreignkey')
    op.drop_column('board_cards', 'in_calendar')
    op.drop_column('board_cards', 'in_gantt')
    op.drop_column('board_cards', 'in_kanban')
    op.drop_column('board_cards', 'event_id')

    op.drop_constraint(
        'ck_board_events_recurring_in_calendar', 'board_events', type_='check'
    )
    op.drop_constraint('uq_board_events_board_key', 'board_events', type_='unique')
    op.drop_column('board_events', 'in_calendar')
