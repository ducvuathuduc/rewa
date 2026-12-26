// A source that also draws the count on a canvas, which REWA cannot compare.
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
const canvas = document.createElement("canvas");
canvas.width = 120;
canvas.height = 24;
app.append(heading, count, canvas, list, form);

function render(items) {
  count.textContent = items.length + " việc";
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.fillText(items.length + " việc", 4, 16);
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
