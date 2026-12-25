import { useId, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  linkTabsListClass,
  linkTabsTriggerClass,
} from "../../../src/components/ui/link-tabs";
import { MovingPill } from "../../../src/components/ui/moving-pill";
import { PillLabel } from "../../../src/components/ui/pill-label";
import { Tabs, TabsList, TabsTrigger } from "../../../src/components/ui/tabs";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "../../../src/components/ui/toggle-group";

// The Boards views: at 390px their rail has no room to spare.
const NAMES = ["Posts", "Calendar", "Kanban", "Gantt"];

function Rails() {
  const [link, setLink] = useState(NAMES[0]);
  const [filter, setFilter] = useState(NAMES[0]!);
  const linkPillId = useId();
  return (
    <>
      <Tabs defaultValue={NAMES[0]}>
        <TabsList aria-label="tabs">
          {NAMES.map((name) => (
            <TabsTrigger key={name} value={name}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <nav
        aria-label="link tabs"
        data-slot="tabs-list"
        className={linkTabsListClass}
      >
        {NAMES.map((name) => (
          <button
            key={name}
            type="button"
            data-slot="tabs-trigger"
            data-active={name === link ? "" : undefined}
            className={linkTabsTriggerClass}
            onClick={() => setLink(name)}
          >
            {name === link ? (
              <MovingPill id={linkPillId} slot="tabs-indicator" />
            ) : null}
            <PillLabel>{name}</PillLabel>
          </button>
        ))}
      </nav>
      <ToggleGroup
        aria-label="segmented filter"
        variant="segmented"
        className="w-fit flex-nowrap"
        value={[filter]}
        onValueChange={(next) => next[0] && setFilter(next[0])}
      >
        {NAMES.map((name, index) => (
          <ToggleGroupItem key={name} value={name} className="flex-none gap-2">
            {name}
            <span className="font-normal tabular-nums">{index + 11}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </>
  );
}

createRoot(document.getElementById("fixture")!).render(<Rails />);
