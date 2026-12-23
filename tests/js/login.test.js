import { expect, it } from "vitest";
import { getGlobal, loadScript } from "./helpers/load.js";

it("shows and hides the password", () => {
  loadScript("login/script.js");
  document.body.innerHTML = `
    <input type="password" id="password" />
    <button class="password-button"><i class="fas fa-eye"></i></button>`;
  const type = () => document.getElementById("password").type;
  const icon = () => document.querySelector("i").className;

  getGlobal("showPassword")();
  expect([type(), icon()]).toEqual(["text", "fas fa-eye-slash"]);
  getGlobal("showPassword")();
  expect([type(), icon()]).toEqual(["password", "fas fa-eye"]);
});
