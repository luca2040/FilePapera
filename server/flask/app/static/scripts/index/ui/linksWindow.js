// The window with the public links, that let anybody download a file or folder only once

const COPIED_MESSAGE_MS = 2000;

function createPublicLink({ path, name }) {
  const create = async () => {
    try {
      const { token } = await createLink(path);
      await openLinksWindow(token);
    } catch (error) {
      showError(error);
    }
  };
  openNamesModal(TRANSLATIONS.create_link_label, [name], create, {
    help: TRANSLATIONS.create_link_help,
    isDangerous: false,
    opensWindow: true,
  });
}

// newToken: the link that was just created, ready to be copied
async function openLinksWindow(newToken = null) {
  let links;
  try {
    ({ links } = await loadLinks());
  } catch (error) {
    showError(error);
    return;
  }

  const list = document.getElementById("links-list");
  list.scrollTop = 0;
  list.replaceChildren(...links.map(createLinkRow));
  updateNoLinksMessage();

  openModal("links-modal");
  const newRow = list.children[links.findIndex(({ token }) => token === newToken)];
  (newRow?.querySelector(".link-copy") ?? list).focus();
}

function updateNoLinksMessage() {
  const list = document.getElementById("links-list");
  if (list.childElementCount > 0) return;
  list.append(createElement("div", "move-empty", TRANSLATIONS.no_links));
}

function createLinkRow({ token, path, file, creation_date, downloading }) {
  const url = createElement("input", "rename-modal-input link-url");
  url.readOnly = true;
  url.value = `${window.location.origin}/share/${token}`;
  url.ariaLabel = `${TRANSLATIONS.public_links} ${path}`;
  url.onfocus = () => url.select();

  const copyButton = createElement("button", "modal-save-button link-copy", TRANSLATIONS.copy_label);
  copyButton.onclick = async () => {
    if (!(await copyText(url))) return;
    copyButton.textContent = TRANSLATIONS.copied_label;
    setTimeout(() => (copyButton.textContent = TRANSLATIONS.copy_label), COPIED_MESSAGE_MS);
  };

  const deleteButton = createElement("button", "view-button", createElement("i", "fa fa-trash"));
  deleteButton.ariaLabel = deleteButton.title = TRANSLATIONS.delete_link_label;

  const row = createElement(
    "div",
    "link-row",
    createElement(
      "div",
      "link-info",
      createElement("span", `link-path ${file ? "add-file-icon" : "add-folder-icon"}`, path),
      createElement("span", "link-date", downloading ? TRANSLATIONS.link_in_use : creation_date)
    ),
    createElement("div", "link-actions", url, copyButton, deleteButton)
  );

  deleteButton.onclick = async () => {
    try {
      await deleteLink(token);
    } catch (error) {
      // It's already gone if somebody used it in the meantime
      if (error.status !== 404) return showError(error);
    }
    row.remove();
    updateNoLinksMessage();
  };
  return row;
}

// Returns false if the browser doesn't allow it: the text stays selected, ready to be copied
async function copyText(input) {
  input.select();
  try {
    await navigator.clipboard.writeText(input.value);
    return true;
  } catch (_) {
    // Without HTTPS the browsers have only the old way
    return document.execCommand("copy");
  }
}
