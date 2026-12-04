// MintySelect's "type to add" hint -- the petty-cash contact fields (step 7) can create a
// Xero contact, but the "+ Add" row only appears once a name is typed. The hint says so
// the moment the box opens, and gives way to the "+ Add" row as soon as there is a name.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import MintySelect, { focusField } from "../MintySelect";
import type { ContactResult } from "../../lib/api";

const HINT = "Type a contact name to add a new contact";

function renderSelect(onCreate: ((name: string) => Promise<ContactResult>) | null) {
  render(
    <MintySelect
      value=""
      onChange={vi.fn()}
      options={["Alice", "Bob"]}
      searchable
      onCreate={onCreate}
      createNoun="contact"
    />,
  );
  return screen.getByRole("textbox");
}

describe("MintySelect create hint", () => {
  it("shows on opening a field that can create", async () => {
    await userEvent.click(renderSelect(vi.fn()));
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("gives way to the + Add row once a new name is typed", async () => {
    await userEvent.type(renderSelect(vi.fn()), "Carol");
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Add .Carol. as a new contact/ })).toBeVisible();
  });

  it("is absent where nothing can be created", async () => {
    await userEvent.click(renderSelect(null));
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});

// A refused submit focuses its first problem field (owner, 2026-12-04). On a select that must not
// open the list, which would cover the error lines under the fields below it.
describe("MintySelect focus from a refused submit", () => {
  function renderWithId() {
    render(
      <MintySelect id="pick" value="" onChange={vi.fn()} options={["Alice", "Bob"]} searchable />,
    );
    return screen.getByRole("textbox");
  }

  it("focusField puts the cursor in it with the list closed", () => {
    const input = renderWithId();
    focusField("pick");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  it("still opens on a click after that, and on tabbing in", async () => {
    const input = renderWithId();
    focusField("pick");
    await userEvent.click(input);
    expect(input).toHaveAttribute("aria-expanded", "true");

    input.blur();
    await userEvent.keyboard("{Escape}");
    await userEvent.tab();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "true");
  });

  it("focuses a plain field too", () => {
    render(<input id="plain" />);
    focusField("plain");
    expect(document.getElementById("plain")).toHaveFocus();
  });
});
