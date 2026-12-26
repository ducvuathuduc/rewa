// A correct port: the same page written with innerHTML and promise chains.
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const root = document.getElementById("app");
root.innerHTML =
  '<h1>Việc cần làm</h1><p class="count"></p><ul></ul>' +
  '<form><label for="new">Việc mới</label><input name="text" id="new"><button type="submit">Thêm</button></form>';
const [count, list, form] = [root.querySelector(".count"), root.querySelector("ul"), root.querySelector("form")];
const field = root.querySelector("#new");

function show(items) {
  count.textContent = `${items.length} việc`;
  list.innerHTML = items.map((i) => `<li class="item">${escapeHtml(i.text)}</li>`).join("");
}

const refresh = () => fetch(`${window.API}/api/items`).then((r) => r.json()).then((d) => show(d.items));

form.onsubmit = (e) => {
  e.preventDefault();
  const body = JSON.stringify({ text: field.value });
  return fetch(`${window.API}/api/items`, { method: "POST", headers: { "content-type": "application/json" }, body }).then(() => {
    field.value = "";
    return refresh();
  });
};

refresh();
