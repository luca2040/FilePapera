import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { click, clickAction, file, folder, isOpen, loadPage, openPage, press, settle } from "./helpers/page.js";

const byId = (id) => document.getElementById(id);
const rows = () => Array.from(document.querySelectorAll(".link-row"));
const confirm = () => byId("delete-file-save").click();
const url = (row) => row.querySelector(".link-url").value;

const link = (token, fields = {}) => ({
  token,
  path: `/dir/${token}.txt`,
  name: `${token}.txt`,
  file: true,
  creation_date: "2026-01-01",
  downloading: false,
  ...fields,
});

// The same url is used to list, create and delete the links
async function openWithLinks(links, { onDelete } = {}) {
  return openPage(
    { "/": [file("/a.txt"), folder("/dir")] },
    {
      handlers: {
        "/links": ({ options, data, params }) => {
          if (options.method === "POST") {
            links.unshift(link("new", { path: data.path }));
            return { body: links[0] };
          }
          if (options.method === "DELETE") {
            links.splice(links.findIndex(({ token }) => token === params.token), 1);
            return onDelete?.();
          }
          return { body: { links: [...links] } };
        },
      },
    }
  );
}

beforeAll(loadPage);
beforeEach(() => {
  vi.stubGlobal("alert", vi.fn());
  vi.spyOn(console, "error").mockImplementation(() => {});
  document.execCommand = vi.fn(() => true);
});
afterEach(() => vi.unstubAllGlobals());

describe("public links", () => {
  it("creates a link only after a confirmation, and shows it with the others", async () => {
    const server = await openWithLinks([link("old", { downloading: true })]);
    clickAction("a.txt", 3);
    expect(byId("delete-file-name").textContent).toBe("a.txt");
    expect(byId("delete-file-help").textContent).toBe(TRANSLATIONS.create_link_help);
    expect(byId("delete-file-save").classList).not.toContain("dangerous");
    expect(server.to("/links")).toEqual([]);

    confirm();
    await vi.waitFor(() => expect(isOpen("links")).toBe(true));

    const [created] = server.to("/links");
    expect(created.data).toEqual({ path: "/a.txt" });
    expect(rows().map(url)).toEqual(
      ["new", "old"].map((token) => `${location.origin}/share/${token}`)
    );
    expect(rows()[0].className).toBe(rows()[1].className);
    expect(document.activeElement).toBe(rows()[0].querySelector(".link-copy"));
    expect(rows()[1].textContent).toContain(TRANSLATIONS.link_in_use);

    // The two windows are a single step in the history of the browser
    await settle();
    expect(isOpen("links")).toBe(true);
    history.back();
    await vi.waitFor(() => expect(isOpen("links")).toBe(false));
    expect(history.state?.modal).toBeFalsy();
  });

  it("creates nothing if it's not confirmed", async () => {
    const server = await openWithLinks([]);
    clickAction("a.txt", 3);
    byId("delete-file-cancel").click();
    await settle();
    expect(isOpen("delete-file")).toBe(false);
    expect(server.to("/links")).toEqual([]);

    // The window is also used to delete: it must not keep the text about links
    clickAction("a.txt", 4);
    expect(byId("delete-file-help").hidden).toBe(true);
    expect(byId("delete-file-save").classList).toContain("dangerous");
    byId("delete-file-cancel").click();
    await settle();
  });

  it("creates the link of the selected folder with the keyboard", async () => {
    const server = await openWithLinks([]);
    click("dir");
    press("l");
    confirm();
    await vi.waitFor(() => expect(isOpen("links")).toBe(true));
    expect(server.to("/links")[0].data).toEqual({ path: "/dir" });
  });

  it("deletes a link", async () => {
    const server = await openWithLinks([link("a"), link("b")]);
    byId("links-button").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    rows()[0].querySelector(".view-button").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(server.to("/links").at(-1).params).toEqual({ token: "a" });
    expect(url(rows()[0])).toContain("/share/b");
  });

  it("removes from the list a link that was used in the meantime", async () => {
    const onDelete = () => ({ status: 404, body: { error: "Link not found" } });
    await openWithLinks([link("a")], { onDelete });
    byId("links-button").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector(".view-button").click();
    await vi.waitFor(() => expect(byId("links-list").textContent).toBe(TRANSLATIONS.no_links));
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([
    [
      "created",
      "POST",
      async () => {
        clickAction("a.txt", 3);
        confirm();
      },
    ],
    ["listed", "GET", async () => byId("links-button").click()],
  ])("shows the error if they can't be %s", async (_, method, action) => {
    const error = { status: 500, body: { error: "Server error" } };
    const answer = ({ options }) =>
      (options.method ?? "GET") === method ? error : { body: { links: [] } };
    await openPage({ "/": [file("/a.txt")] }, { handlers: { "/links": answer } });
    await action();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(isOpen("links")).toBe(false);
    await vi.waitFor(() => expect(history.state?.modal).toBeFalsy());
  });

  it("keeps in the list a link that could not be deleted", async () => {
    const onDelete = () => ({ status: 500, body: { error: "Server error" } });
    await openWithLinks([link("a")], { onDelete });
    byId("links-button").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector(".view-button").click();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(rows()).toHaveLength(1);
  });

  it.each([
    ["with HTTPS", { writeText: vi.fn().mockResolvedValue() }, 0],
    ["without HTTPS", undefined, 1],
  ])("copies the link %s", async (_, clipboard, commands) => {
    vi.stubGlobal("navigator", { clipboard, platform: "" });
    await openWithLinks([link("a")]);
    byId("links-button").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const button = rows()[0].querySelector(".link-copy");
    button.click();
    await vi.waitFor(() => expect(button.textContent).toBe(TRANSLATIONS.copied_label));
    if (clipboard) expect(clipboard.writeText).toHaveBeenCalledWith(url(rows()[0]));
    expect(document.execCommand).toHaveBeenCalledTimes(commands);
  });
});
