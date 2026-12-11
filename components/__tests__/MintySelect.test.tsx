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

// Step 1's Country list: a line under the suggested countries, between them and the A-Z tail
// (the user, 2026-12-11). Only on the whole list: typing filters it, and the line goes.
describe("MintySelect divider", () => {
  const OPTIONS = [
    { value: "HK", label: "Hong Kong" },
    { value: "US", label: "United States" },
    { value: "AF", label: "Afghanistan" },
  ];
  function renderDivided() {
    const view = render(
      <MintySelect value="" onChange={vi.fn()} options={OPTIONS} searchable dividerAfter="US" />,
    );
    return { box: screen.getByRole("textbox"), ...view };
  }

  it("draws one line after the named option", async () => {
    const { box, container } = renderDivided();
    await userEvent.click(box);
    const lines = container.querySelectorAll(".mselect-divider");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveAttribute("role", "separator");
    expect(lines[0].previousElementSibling).toHaveTextContent("United States");
    expect(lines[0].nextElementSibling).toHaveTextContent("Afghanistan");
  });

  it("drops the line while the list is filtered", async () => {
    const { box, container } = renderDivided();
    await userEvent.type(box, "a");
    expect(container.querySelector(".mselect-divider")).toBeNull();
  });

  it("keeps arrow keys on the options, never the line", async () => {
    renderDivided();
    await userEvent.click(screen.getByRole("textbox"));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });
});
