"use client";

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import { apiErrorReference } from "@/lib/api-errors";
import {
  archiveKanbanCard,
  archiveKanbanStage,
  createKanbanLabel,
  createKanbanStage,
  createObjectiveCard,
  createRecordCard,
  deleteKanbanLabel,
  isStaleKanbanWrite,
  kanbanErrorMessage,
  moveKanbanCard,
  orderKanbanStages,
  restoreKanbanCard,
  setKanbanCardLabels,
  setKanbanCardTabs,
  updateKanbanLabel,
  updateKanbanStage,
  type CardTabs,
  type StageChanges,
} from "../adapters/board-kanban-api";
import {
  saveCardFields,
  type CardFieldChanges,
} from "../adapters/board-card-sheet-api";
import { kanbanKeys } from "../adapters/board-kanban-queries";
import type {
  ChartColor,
  KanbanCard,
  KanbanLabel,
  KanbanStage,
} from "../adapters/board-kanban-schemas";
import { applyMove, STARTER_STAGES, type CardTab } from "../domain/kanban";
import { invalidateCardCalendarReads } from "./use-my-calendar-data";

/**
 * Every Kanban change for one board: card moves that save at once with
 * Undo (BR65, the Four Moments Rule), card adds, labels and archive, and
 * the managers' stage and label changes. A move shows at once; only the
 * moving card locks; a refusal puts the board back and reads it again.
 */
export function useKanbanCommands(boardId: string) {
  const client = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const pendingRef = useRef(new Set<string>());
  const cardsKey = kanbanKeys.cards(boardId);

  const lock = (cardId: string, locked: boolean) => {
    if (locked) pendingRef.current.add(cardId);
    else pendingRef.current.delete(cardId);
    setPending(new Set(pendingRef.current));
  };
  const setCards = (update: (cards: KanbanCard[]) => KanbanCard[]) =>
    client.setQueryData<KanbanCard[]>(cardsKey, (cards) =>
      cards ? update(cards) : cards,
    );
  const invalidateCalendarCards = useCallback(() => {
    invalidateCardCalendarReads(client, boardId);
  }, [boardId, client]);
  const replaceCard = (saved: KanbanCard) => {
    setCards((cards) => {
      const others = cards.filter((card) => card.id !== saved.id);
      return saved.archivedAt === null ? [...others, saved] : others;
    });
    invalidateCalendarCards();
  };
  const refresh = useCallback(() => {
    invalidateCalendarCards();
    return client.invalidateQueries({ queryKey: kanbanKeys.board(boardId) });
  }, [boardId, client, invalidateCalendarCards]);
  const fail = (error: unknown) => {
    toast.add({
      title: kanbanErrorMessage(error),
      type: "error",
      reference: apiErrorReference(error),
    });
    void refresh();
  };

  /** The place of a card among its stage's other cards, for Undo. */
  const placeOf = (cards: readonly KanbanCard[], card: KanbanCard) =>
    cards
      .filter(
        (item) =>
          item.stageId === card.stageId &&
          item.id !== card.id &&
          item.archivedAt === null,
      )
      .filter((item) => {
        const rank = item.rank ?? 0;
        const target = card.rank ?? 0;
        return rank < target || (rank === target && item.id < card.id);
      }).length;

  async function move(
    card: KanbanCard,
    stage: { id: string; name: string },
    position: number | null,
    /** `quiet`: the card's sheet says where it went, so no toast shows. */
    options: { undo?: boolean; quiet?: boolean } = {},
  ): Promise<KanbanCard | null> {
    if (pendingRef.current.has(card.id)) return null;
    const before = client.getQueryData<KanbanCard[]>(cardsKey) ?? [];
    const origin = before.find((item) => item.id === card.id) ?? card;
    const back = { stageId: origin.stageId, position: placeOf(before, origin) };
    lock(card.id, true);
    setCards((cards) => applyMove(cards, card.id, stage.id, position));
    try {
      const saved = await moveKanbanCard(boardId, {
        cardId: card.id,
        revision: origin.revision,
        stageId: stage.id,
        position,
      });
      replaceCard(saved);
      void client.invalidateQueries({ queryKey: kanbanKeys.stages(boardId) });
      if (!options.undo && !options.quiet) {
        const from = client
          .getQueryData<KanbanStage[]>(kanbanKeys.stages(boardId))
          ?.find((item) => item.id === back.stageId);
        toast.add({
          title: `Moved to ${stage.name}`,
          type: "success",
          action: from
            ? {
                label: "Undo",
                onClick: () =>
                  void move(
                    saved,
                    { id: from.id, name: from.name },
                    back.position,
                    {
                      undo: true,
                    },
                  ),
              }
            : undefined,
        });
      }
      return saved;
    } catch (error) {
      client.setQueryData(cardsKey, before);
      if (isStaleKanbanWrite(error)) {
        toast.add({
          title: kanbanErrorMessage(error),
          type: "error",
          reference: apiErrorReference(error),
        });
        void refresh();
      } else fail(error);
      return null;
    } finally {
      lock(card.id, false);
    }
  }

  async function addObjective(input: {
    stageId: string | null;
    title: string;
    inKanban: boolean;
    inGantt: boolean;
    inCalendar: boolean;
    startOn?: string | null;
    dueOn?: string | null;
  }) {
    const card = await createObjectiveCard(boardId, input);
    replaceCard(card);
    void client.invalidateQueries({ queryKey: kanbanKeys.stages(boardId) });
    return card;
  }

  async function addRecordCard(input: {
    stageId: string | null;
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
    inKanban: boolean;
    inGantt: boolean;
    inCalendar: boolean;
  }) {
    const card = await createRecordCard(boardId, input);
    replaceCard(card);
    void client.invalidateQueries({ queryKey: kanbanKeys.stages(boardId) });
    return card;
  }

  async function saveFields(
    card: KanbanCard,
    changes: CardFieldChanges,
  ): Promise<KanbanCard | null> {
    if (pendingRef.current.has(card.id)) return null;
    lock(card.id, true);
    try {
      const sheet = await saveCardFields(boardId, card, changes);
      replaceCard(sheet.card);
      void client.invalidateQueries({
        queryKey: kanbanKeys.card(boardId, card.id),
      });
      return sheet.card;
    } catch (error) {
      fail(error);
      return null;
    } finally {
      lock(card.id, false);
    }
  }

  async function setTabs(
    card: KanbanCard,
    changes: Partial<CardTabs>,
    options: { throwOnError?: boolean } = {},
  ): Promise<KanbanCard | null> {
    if (pendingRef.current.has(card.id)) return null;
    lock(card.id, true);
    try {
      const saved = await setKanbanCardTabs(boardId, card, changes);
      replaceCard(saved);
      void client.invalidateQueries({ queryKey: kanbanKeys.stages(boardId) });
      void client.invalidateQueries({
        queryKey: kanbanKeys.card(boardId, card.id),
      });
      return saved;
    } catch (error) {
      if (options.throwOnError) throw error;
      fail(error);
      return null;
    } finally {
      lock(card.id, false);
    }
  }

  async function removeFromTab(
    card: KanbanCard,
    tab: CardTab,
    options: { throwOnError?: boolean } = {},
  ) {
    return setTabs(
      card,
      tab === "kanban"
        ? { inKanban: false }
        : tab === "gantt"
          ? { inGantt: false }
          : { inCalendar: false },
      options,
    );
  }

  async function setLabels(card: KanbanCard, labelIds: string[]) {
    if (pendingRef.current.has(card.id)) return;
    lock(card.id, true);
    try {
      replaceCard(await setKanbanCardLabels(boardId, card, labelIds));
    } catch (error) {
      fail(error);
    } finally {
      lock(card.id, false);
    }
  }

  async function archive(
    card: KanbanCard,
    name: string,
    options: { throwOnError?: boolean } = {},
  ): Promise<boolean> {
    if (pendingRef.current.has(card.id)) return false;
    lock(card.id, true);
    try {
      const saved = await archiveKanbanCard(boardId, card);
      replaceCard(saved);
      void client.invalidateQueries({ queryKey: kanbanKeys.stages(boardId) });
      toast.add({
        title: `${name} archived`,
        type: "success",
        action: {
          label: "Undo",
          onClick: () =>
            void restoreKanbanCard(boardId, saved).then(replaceCard, fail),
        },
      });
      return true;
    } catch (error) {
      if (options.throwOnError) throw error;
      fail(error);
      return false;
    } finally {
      lock(card.id, false);
    }
  }

  // ---- Stages and labels (managers) ----
  const setStages = (stages: KanbanStage[]) =>
    client.setQueryData(kanbanKeys.stages(boardId), stages);
  const upsertStage = (saved: KanbanStage) =>
    client.setQueryData<KanbanStage[]>(kanbanKeys.stages(boardId), (stages) =>
      stages
        ? [...stages.filter((stage) => stage.id !== saved.id), saved].sort(
            (left, right) => left.position - right.position,
          )
        : [saved],
    );

  async function addStage(name: string, color: ChartColor | null = null) {
    upsertStage(await createKanbanStage(boardId, { name, color }));
  }

  /** Three stages in order; a refusal keeps the ones already added. */
  async function addStarterStages() {
    for (const stage of STARTER_STAGES) await addStage(stage.name, stage.color);
  }

  async function changeStage(stage: KanbanStage, changes: StageChanges) {
    try {
      upsertStage(await updateKanbanStage(boardId, stage, changes));
    } catch (error) {
      void refresh();
      throw error;
    }
  }

  async function orderStages(stageIds: string[]) {
    const before = client.getQueryData<KanbanStage[]>(
      kanbanKeys.stages(boardId),
    );
    if (before)
      setStages(
        stageIds.flatMap((id, position) => {
          const stage = before.find((item) => item.id === id);
          return stage ? [{ ...stage, position }] : [];
        }),
      );
    try {
      setStages(await orderKanbanStages(boardId, stageIds));
    } catch (error) {
      if (before) setStages(before);
      fail(error);
    }
  }

  async function archiveStage(
    stage: KanbanStage,
    cards: "move" | "archive",
    targetStageId: string | null,
  ) {
    await archiveKanbanStage(boardId, {
      stageId: stage.id,
      revision: stage.revision,
      cards,
      targetStageId,
    });
    void refresh();
  }

  const upsertLabel = (saved: KanbanLabel) =>
    client.setQueryData<KanbanLabel[]>(kanbanKeys.labels(boardId), (labels) =>
      [...(labels ?? []).filter((label) => label.id !== saved.id), saved].sort(
        (left, right) => left.position - right.position,
      ),
    );

  async function addLabel(name: string, color: ChartColor) {
    upsertLabel(await createKanbanLabel(boardId, { name, color }));
  }
  async function changeLabel(
    label: KanbanLabel,
    changes: Partial<{ name: string; color: ChartColor }>,
  ) {
    upsertLabel(await updateKanbanLabel(boardId, label, changes));
  }
  async function removeLabel(label: KanbanLabel) {
    await deleteKanbanLabel(boardId, label);
    client.setQueryData<KanbanLabel[]>(kanbanKeys.labels(boardId), (labels) =>
      labels?.filter((item) => item.id !== label.id),
    );
    setCards((cards) =>
      cards.map((card) => ({
        ...card,
        labelIds: card.labelIds.filter((id) => id !== label.id),
      })),
    );
  }

  return {
    pending,
    refresh,
    move,
    addObjective,
    addRecordCard,
    saveFields,
    setTabs,
    removeFromTab,
    setLabels,
    archive,
    addStage,
    addStarterStages,
    changeStage,
    orderStages,
    archiveStage,
    addLabel,
    changeLabel,
    removeLabel,
  };
}

export type KanbanCommands = ReturnType<typeof useKanbanCommands>;
