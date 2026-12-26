// A source that prints a new random id on every load: unstable unless the uuids normalizer is on.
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
const id = document.createElement("p");
id.className = "id";
id.textContent = "Phiên " + crypto.randomUUID();
app.append(heading, id, count, list, form);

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

async function load() {
  const res = await fetch(API + "/api/items");
  render((await res.json()).items);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = input.value;
  await fetch(API + "/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  input.value = "";
  await load();
});

load();
