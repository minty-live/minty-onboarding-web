/**
 * The file preview, through `@minty/shared/filePreview`: registered here so the "Talk to Minty"
 * chat can show an attached PDF (user, 2026-12-08; its photos need nothing). Imported by
 * components/ui/SidebarShell.tsx, which draws the chat.
 *
 * This app loads no icon font (its sidebar draws SVGs - app/globals.css), so the viewer's icons
 * are hidden: each is decoration beside its own sentence ("Loading preview…", the password
 * prompt). It shows no SAVED file - the chat's files are still in the browser - so nothing ever
 * asks it to fetch one; if something does, it fails loudly rather than drawing an empty preview.
 */
import { registerFilePreviewHost } from "@minty/shared/filePreview";

registerFilePreviewHost({
  iconClass: "hidden",
  fetchBlob: (apiPath) =>
    Promise.reject(new Error(`minty-onboarding-web previews no saved file (asked for ${apiPath})`)),
});

export * from "@minty/shared/filePreview";
