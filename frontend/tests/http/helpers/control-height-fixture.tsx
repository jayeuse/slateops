import { createRoot } from "react-dom/client";
import { Button } from "../../../src/components/ui/button";
import { Combobox, ComboboxInput } from "../../../src/components/ui/combobox";
import { Input } from "../../../src/components/ui/input";
import {
  InputGroup,
  InputGroupInput,
} from "../../../src/components/ui/input-group";
import { NativeSelect } from "../../../src/components/ui/native-select";
import { Select, SelectItem } from "../../../src/components/ui/select";

function Controls() {
  return (
    <>
      <Button aria-label="button">Save view</Button>
      <Button aria-label="small button" size="sm">
        Refresh
      </Button>
      <Button aria-label="icon button" size="icon">
        ×
      </Button>
      <Input aria-label="input" />
      <Select aria-label="select" value="a" onValueChange={() => {}}>
        <SelectItem value="a">View</SelectItem>
      </Select>
      <NativeSelect aria-label="native select">
        <option>View</option>
      </NativeSelect>
      <InputGroup aria-label="input group">
        <InputGroupInput />
      </InputGroup>
      <Combobox items={[]}>
        <ComboboxInput aria-label="search box" />
      </Combobox>
    </>
  );
}

createRoot(document.getElementById("fixture")!).render(
  <>
    <main id="main-content" data-skin="page">
      <section aria-label="page">
        <Controls />
      </section>
      <section aria-label="slim page" className="slim-ui">
        <Controls />
      </section>
    </main>
    {/* A picker or a dialog, outside the page: its list scrolls. */}
    <section
      aria-label="full popup"
      className="flex flex-col overflow-y-auto"
      style={{ height: 100 }}
    >
      <Controls />
    </section>
  </>,
);
