import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmDialog } from "../../../src/components/ui/confirm-dialog";

type Hold = "none" | "pending" | "other change" | "reason";

function ConfirmFixture() {
  const [open, setOpen] = useState(false);
  const [hold, setHold] = useState<Hold>("none");
  const [error, setError] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [emptyChild, setEmptyChild] = useState<false | null | undefined>(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <output>{log.join(",")}</output>
      <ConfirmDialog
        open={open}
        title="Delete group?"
        description="Night crew is deleted."
        confirmLabel="Delete group"
        tone="destructive"
        pending={hold === "pending"}
        pendingLabel="Deleting…"
        locked={hold === "pending" || hold === "other change"}
        disabledReason={hold === "reason" ? "Choose a new owner first." : null}
        error={error}
        errorReference={error ? "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c" : ""}
        onConfirm={() => setLog((all) => [...all, "confirm"])}
        onCancel={() => {
          setLog((all) => [...all, "cancel"]);
          setOpen(false);
        }}
      >
        {emptyChild}
      </ConfirmDialog>
      {/* The tests set a state from outside the modal. */}
      {(["none", "pending", "other change", "reason"] as const).map((next) => (
        <button key={next} data-hold={next} onClick={() => setHold(next)} />
      ))}
      <button data-hold="error" onClick={() => setError("Not deleted.")} />
      <button data-child="false" onClick={() => setEmptyChild(false)} />
      <button data-child="null" onClick={() => setEmptyChild(null)} />
      <button data-child="undefined" onClick={() => setEmptyChild(undefined)} />
    </>
  );
}

createRoot(document.getElementById("fixture")!).render(<ConfirmFixture />);
