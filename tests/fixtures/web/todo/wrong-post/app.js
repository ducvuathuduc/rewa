// A wrong port: it posts {title} instead of {text}, so the API answers 400, and it
// adds the item locally instead of loading the list again.
const API = window.API;
const app = document.getElementById("app");
const heading = document.createElement("h1");
heading.textContent = "Việc cần làm";
const count = document.createElement("p");
count.className = "count";
const list = document.createElement("ul");
const form = document.createElement("form");
const label = document.createElement("label");
label.htmlFor = "new";
label.textContent = "Việc mới";
const input = document.createElement("input");
input.id = "new";
input.name = "text";
const button = document.createElement("button");
button.type = "submit";
button.textContent = "Thêm";
form.append(label, input, button);
app.append(heading, count, list, form);

function render(items) {
  count.textContent = items.length + " việc";
  list.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      li.className = "item";
      li.textContent = item.text;
      return li;
    }),
  );
}

let shown = [];

async function load() {
  const res = await fetch(API + "/api/items");
  shown = (await res.json()).items;
  render(shown);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = input.value;
  await fetch(API + "/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: text }) });
  input.value = "";
  shown = [...shown, { id: "local", text }];
  render(shown);
});

load();
