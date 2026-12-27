// Which routes a server has, by its source. Express and Hono run here, so their own router says whether REWA names what is there.

import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { reachedBy } from "../../src/rewrite/offers.js";
import { routesIn, routesOfOpenApi } from "../../src/rewrite/routes.js";

type Files = Record<string, string>;
const found = (files: Files): string[] => routesIn(new Map(Object.entries(files))).map((r) => `${r.method ?? "ANY"} ${r.path}`);

const EXPRESS: Files = {
  "server.js": `const express = require("express");
const users = require("./routes/users");
const { orders } = require("./routes/orders");
const app = express();
const admin = express.Router();
const cache = new Map([["/cached", 1]]);
// app.get("/gone", h("gone"));
app.set("title", "shop");
app.get("title");
cache.get("/cached");
app.get("/", h("home"));
app.get(["/a", "/b"], h("two paths"));
for (const kind of ["7"]) app.get("/made/" + kind + "/x", h("made"));
app.get("/hidden".replace("hidden", "other"), (_, res) => res.end());
app.route("/books/:id").get(h("book")).put(h("change book"))
  .delete(h("no book"));
app.use(express.json());
app.use("/users", h.pass, users);
app.use("/shop", orders);
admin.post("/reset", h("reset"));
app.use("/admin", admin);
require("./routes/extra")(app);
app.all("/any", h("any"));
module.exports = app;
`,
  "routes/users.js": `const router = require("express").Router();
const details = require("express").Router({ mergeParams: true });
router.get("/", h("users"));
router.post("/", h("new user"));
router.get("/:id", h("user"));
details.get("/posts", h("posts of a user"));
router.use("/:id/details", details);
const remote = () => fetch("/api/remote").then((r) => r.json());
module.exports = router;
`,
  "routes/orders.js": `const { Router } = require("express");
const orders = Router();
const BASE = "/orders";
orders.get(BASE, h("orders"));
orders.patch(\`\${BASE}/:id/state\`, h("order state"));
module.exports = { orders };
`,
  "routes/extra.js": `const axios = { get: () => 0 };
const api = axios;
module.exports = (app) => {
  api.get("/not/mine", { params: {} });
  app.get("/extra/:name.txt", (req, res) => h("extra")(req, res));
};
`,
};
const HONO: Files = {
  "src/app.js": `const { Hono } = require("hono");
const books = require("./books");
const app = new Hono().basePath("/v1");
app.get("/", h("home")).post("/login", h("login"));
app.route("/books", books);
app.on("PURGE", "/cache", h.none);
module.exports = app;
`,
  "src/books.js": `const { Hono } = require("hono");
const books = new Hono();
books.get("/", h("books"));
books.get("/:id", h("book"));
books.delete("/:id", h("no book"));
module.exports = books;
`,
};

/** Runs the files with the real framework. \`make\` answers a request with the name of its handler, and notes it. */
function run<T>(files: Files, main: string, make: (name: string) => unknown, more: object): T {
  const real = createRequire(import.meta.url);
  const loaded = new Map<string, unknown>();
  const load = (file: string): unknown => {
    if (!loaded.has(file)) {
      const module = { exports: {} as unknown };
      new Function("require", "module", "h", files[file]!)((name: string) => (name.startsWith(".") ? load(`${posix.join(posix.dirname(file), name)}.js`) : real(name)), module, Object.assign(make, more));
      loaded.set(file, module.exports);
    }
    return loaded.get(file);
  };
  return load(main) as T;
}
const filled = (path: string): string => path.replace(/:\w+|\$\{\w+\}/g, "7");

describe("a real framework", () => {
  it("has every route of Express that REWA names, and no other", async () => {
    const [asked, all] = [[] as string[], new Set<string>()];
    const app = run<import("express").Express>(EXPRESS, "server.js", (name: string) => (all.add(name), (_: unknown, res: { end: (s: string) => void }) => (asked.push(name), res.end(name))), { pass: (_q: unknown, _s: unknown, next: () => void) => next() });
    const server = app.listen(0);
    await new Promise((go) => server.once("listening", go));
    const routes = routesIn(new Map(Object.entries(EXPRESS)));
    for (const r of routes) {
      const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${filled(r.path)}`, { method: r.method ?? "GET" });
      expect([r, answer.status]).toEqual([r, 200]);
    }
    server.close();
    // One handler stands behind two paths.
    expect(asked.sort()).toEqual([...all, "two paths"].sort());
    expect(routes.find((r) => r.path === "/users/:id/details/posts")).toMatchObject({ method: "GET", at: "routes/users.js:6" });
    expect(routes.map((r) => r.loose)).not.toContain(true);
  });

  it("has every route of Hono that REWA names, and no other", async () => {
    const [asked, all] = [[] as string[], new Set<string>()];
    const app = run<{ request: (path: string, o: object) => Promise<Response> }>(HONO, "src/app.js", (name: string) => (all.add(name), (c: { text: (s: string) => Response }) => (asked.push(name), c.text(name))), { none: () => new Response("") });
    for (const r of routesIn(new Map(Object.entries(HONO)))) expect([r, (await app.request(filled(r.path), { method: r.method })).status]).toEqual([r, 200]);
    expect(asked.sort()).toEqual([...all].sort());
  });
});

describe("the source of a server", () => {
  it.each<[string, Files, string[]]>([
    ["Fastify", {
      "server.js": 'const fastify = require("fastify")({ logger: true });\nfastify.get("/health", async () => "ok");\nfastify.route({ method: ["GET", "HEAD"], url: "/file/:name", handler: file });\nfastify.register(require("./users"), { prefix: "/v1/users" });\n',
      "users.js": 'module.exports = async function (fastify, opts) {\n  fastify.get("/", list);\n  fastify.post("/", { schema }, create);\n};\n',
    }, ["GET /health", "GET /file/:name", "HEAD /file/:name", "GET /v1/users", "POST /v1/users"]],
    ["Koa with a router", { "app.js": 'const Router = require("@koa/router");\nconst router = new Router({ prefix: "/posts" });\nrouter.get("/", all);\nrouter.del("/:id", remove);\napp.use(router.routes());\n' }, ["GET /posts", "DELETE /posts/:id"]],
    ["NestJS", {
      "src/main.ts": 'const app = await NestFactory.create(AppModule);\napp.setGlobalPrefix("api");\nawait app.listen(3000);\n',
      "src/cats.controller.ts": '@ApiTags("cats")\n@Controller("cats")\nexport class CatsController {\n  constructor(private readonly cats: CatsService) {}\n  @Get()\n  all() { return this.cats.get("/x"); }\n  @UseGuards(Admin)\n  @Delete(":id")\n  remove(@Param("id") id: string) {}\n}\n',
    }, ["GET /api/cats", "DELETE /api/cats/:id"]],
    ["Node without a framework", { "server.js": 'const http = require("http");\nhttp.createServer((req, res) => {\n  switch (`${req.method} ${req.url}`) {\n    case "GET /price": return price(res);\n    case "POST /orders": return order(res);\n  }\n  if (req.url === "/health" && req.method === "GET") return ok(res);\n  if (req.url === "/old") return old(res);\n}).listen(80);\n' }, ["GET /health", "ANY /old", "GET /price", "POST /orders"]],
    ["Flask", {
      "shop/__init__.py": 'from flask import Flask\nfrom .users import bp as users_bp\nfrom shop import orders\ndef create_app():\n    app = Flask(__name__)\n    app.register_blueprint(users_bp)\n    app.register_blueprint(orders.bp, url_prefix="/v2/orders")\n    @app.route("/")\n    def home(): return "ok"\n    return app\n',
      "shop/users.py": 'from flask import Blueprint\nbp = Blueprint("users", __name__, url_prefix="/users")\n@bp.route("/<int:id>", methods=["GET", "PUT"])\ndef user(id):\n    """Asks @bp.route("/no") for it."""\n    return requests.get("/elsewhere")\n@bp.post("/")\ndef create(): pass\n',
      "shop/orders.py": 'bp = Blueprint("orders", __name__, url_prefix="/orders")\n@bp.route("/<id>")\ndef order(id): pass\n',
    }, ["GET /", "GET /users/<int:id>", "PUT /users/<int:id>", "POST /users", "GET /v2/orders/<id>"]],
    ["FastAPI", {
      "app/main.py": 'from fastapi import FastAPI\nfrom app.routers import items\napp = FastAPI()\napp.include_router(items.router, prefix="/api")\n@app.get("/health")\nasync def health(): ...\n',
      "app/routers/items.py": 'router = APIRouter(prefix="/items", tags=["items"])\n@router.get("/{item_id}", response_model=Item)\nasync def read(item_id: int): ...\n@router.delete(\n    "/{item_id}",\n)\nasync def remove(item_id: int): ...\n',
    }, ["GET /health", "GET /api/items/{item_id}", "DELETE /api/items/{item_id}"]],
    ["Django", {
      "site/urls.py": 'from django.urls import include, path\nurlpatterns = [\n    path("", home),\n    path("polls/", include("polls.urls")),\n    # path("old/", old),\n]\n',
      "polls/urls.py": 'urlpatterns = [\n    path("<int:question_id>/vote/", views.vote, name="vote"),\n    re_path(r"^archive/(?P<year>[0-9]{4})/$", views.year),\n]\n',
    }, ["ANY /", "ANY /polls/<int:question_id>/vote", "ANY /polls/archive/(?P<year>[0-9]{4})"]],
    ["the standard library of Go", { "main.go": 'package main\nfunc main() {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("GET /items/{id}", show)\n\tmux.HandleFunc("/files/", files)\n\thttp.HandleFunc("/ping", ping)\n\tresp, err := http.Get("http://example.com/x")\n}\n' }, ["GET /items/{id}", "ANY /files", "ANY /ping"]],
    ["chi", { "main.go": 'package main\nimport "github.com/go-chi/chi/v5"\nfunc main() {\n\tr := chi.NewRouter()\n\tr.Get("/", home)\n\tr.Route("/articles", func(r chi.Router) {\n\t\tr.Post("/", create)\n\t\tr.Route("/{id}", func(r chi.Router) { r.Get("/", show) })\n\t})\n\tr.Mount("/admin", adminRouter())\n}\nfunc adminRouter() http.Handler {\n\tr := chi.NewRouter()\n\tr.Get("/users", users)\n\treturn r\n}\n' }, ["GET /", "POST /articles", "GET /articles/{id}", "GET /admin/users"]],
    ["gorilla/mux", { "main.go": 'package main\nfunc main() {\n\tr := mux.NewRouter()\n\tapi := r.PathPrefix("/api").Subrouter()\n\tapi.HandleFunc("/books/{id:[0-9]+}", book).Methods("GET", http.MethodPut)\n}\n' }, ["GET /api/books/{id:[0-9]+}", "PUT /api/books/{id:[0-9]+}"]],
    ["JAX-RS", { "Books.java": 'import jakarta.ws.rs.*;\n@Path("/books")\n@Produces("application/json")\npublic class Books {\n  @GET\n  public List<Book> all() { return List.of(); }\n  @DELETE\n  @Path("{id}")\n  public void remove(@PathParam("id") long id) {}\n}\n' }, ["GET /books", "DELETE /books/{id}"]],
    ["Spring", { "Pets.java": 'import org.springframework.web.bind.annotation.*;\n@RestController\n@RequestMapping("/owners/{ownerId}")\npublic class Pets {\n  @GetMapping({"/pets", "/animals"})\n  List<Pet> all() { return rest.getForObject("/remote", List.class); }\n  @RequestMapping(value = "/pets", method = RequestMethod.POST, produces = "text/plain")\n  String add() { return "}"; }\n  @PutMapping\n  void change() {}\n}\n' }, ["GET /owners/{ownerId}/pets", "GET /owners/{ownerId}/animals", "PUT /owners/{ownerId}", "POST /owners/{ownerId}/pets"]],
    ["Sinatra", { "app.rb": 'require "sinatra"\nget "/hello/:name" do\n  "hi"\nend\npost "/form" do\n  settings.get "/x"\nend\n' }, ["GET /hello/:name", "POST /form"]],
    ["Rails", { "config/routes.rb": 'Rails.application.routes.draw do\n  root "home#show"\n  get "about", to: "pages#about"\n  resources :posts, only: [:index, :show] do\n    resources :comments, only: :create\n    member do\n      post :publish\n    end\n  end\n  namespace :admin do\n    resource :profile, except: %i[new edit destroy]\n  end\nend\n' }, ["GET /", "GET /about", "GET /posts", "GET /posts/:id", "POST /posts/:post_id/comments", "POST /posts/:id/publish", "POST /admin/profile", "GET /admin/profile", "PATCH /admin/profile", "PUT /admin/profile"]],
    ["Laravel", { "routes/api.php": '<?php\nuse Illuminate\\Support\\Facades\\Route;\nRoute::get("/user", fn () => 1)->middleware("auth");\nRoute::prefix("admin")->middleware("auth")->group(function () {\n    Route::post("users", [Users::class, "store"]);\n});\nRoute::apiResource("photos", PhotoController::class)->only(["index", "show"]);\n$x = Http::get("/remote", []);\n' }, ["GET /api/user", "POST /api/admin/users", "GET /api/photos", "GET /api/photos/{id}"]],
    ["Slim", { "public/index.php": '<?php\n$app = AppFactory::create();\n$app->get("/", Home::class);\n$app->group("/users", function (Group $group) {\n    $group->get("", List::class);\n    $group->map(["PUT", "PATCH"], "/{id}", Change::class);\n});\n$client->get("/remote", []);\n' }, ["GET /", "GET /users", "PUT /users/{id}", "PATCH /users/{id}"]],
    ["Symfony", { "src/Blog.php": '<?php\n#[Route("/blog", name: "blog_")]\nclass Blog extends AbstractController {\n    #[Route("/{slug}", name: "show", methods: ["GET"])]\n    public function show(string $slug): Response {}\n    #[Route("/new", methods: ["GET", "POST"])]\n    public function add(): Response {}\n}\n' }, ["GET /blog/{slug}", "GET /blog/new", "POST /blog/new"]],
    ["ASP.NET", {
      "Program.cs": 'var app = WebApplication.CreateBuilder(args).Build();\nvar v1 = app.MapGroup("/v1");\nv1.MapGet("/items/{id:int}", (int id) => id);\napp.MapPost("/login", Login);\nvar r = await http.GetAsync("/remote");\n',
      "Controllers/UsersController.cs": '[ApiController]\n[Route("api/[controller]")]\npublic class UsersController : ControllerBase {\n  [HttpGet]\n  public IActionResult All() => Ok();\n  [HttpDelete("{id}"), Authorize]\n  public IActionResult Remove(int id) => Ok();\n  [HttpGet("/status")]\n  public IActionResult Status() => Ok();\n}\n',
    }, ["GET /v1/items/{id:int}", "POST /login", "GET /api/Users", "DELETE /api/Users/{id}", "GET /status"]],
  ])("declares the routes of %s", (_, files, routes) => {
    expect(found(files)).toEqual(routes);
  });

  it("names nothing in a page that asks a server, and nothing in a program without one", () => {
    expect(found({
      "src/api.ts": 'import axios from "axios";\nconst api = axios.create({ baseURL: "/api" });\nexport const users = () => api.get("/users", { params: {} });\nexport const save = (u: User) => axios.post("/users", u);\n',
      "src/page.tsx": 'import api from "./api";\nimport { useRouter } from "next/router";\nconst router = useRouter();\nif (location.pathname === "/about") show();\napi.get("/users", (r) => r);\nrouter.push("/home", undefined);\n',
      "tool.py": 'import requests\nrequests.get("/x")\nsession.post("/y", data=1)\n',
      "client.go": 'package client\nfunc Users(c *Client) { c.Get("/users", nil); http.Post("/x", "text/plain", nil) }\n',
    })).toEqual([]);
  });

  it("reads OpenAPI and Swagger files", () => {
    const paths = { "/pets/{id}": { get: {}, delete: {}, parameters: [] } };
    expect(routesOfOpenApi("openapi.json", JSON.stringify({ openapi: "3.1.0", servers: [{ url: "https://x.org/v1" }], paths })).map((r) => `${r.method} ${r.path}`)).toEqual(["GET /v1/pets/{id}", "DELETE /v1/pets/{id}"]);
    expect(routesOfOpenApi("swagger.yml", "swagger: '2.0'\nbasePath: /api\npaths:\n  /pets:\n    post: {}\n")).toMatchObject([{ method: "POST", path: "/api/pets", at: "swagger.yml:4" }]);
    expect(routesOfOpenApi("openapi.json", '{"paths": 1}')).toEqual([]);
  });
});

describe("the routes that requests reach", () => {
  const routes = (...said: string[]): Parameters<typeof reachedBy>[1] => said.map((s) => ((m) => ({ ...(m[1] === "ANY" ? {} : { method: m[1]! }), path: m[2]!, at: m[3] ?? "server.js:1", ...(m[4] === undefined ? {} : { loose: true as const }) }))(/^(\S+) (\S+)(?: (\S+))?( loose)?$/.exec(s)!));
  const reached = (said: string[], ...asked: [string, string, number?][]): string[] => [...reachedBy(asked.map(([method, path, status]) => ({ method, path, ...(status === undefined ? {} : { status }) })), routes(...said))].map((r) => `${r.method ?? "ANY"} ${r.path}`);

  it("gives a request to the route that fits best", () => {
    const all = ["GET /owners/new", "GET /owners/{id}", "ANY /owners", "GET /owners/{id}/pets"];
    expect(reached(all, ["GET", "/owners/new"])).toEqual(["GET /owners/new"]);
    expect(reached(all, ["GET", "/owners/{{id}}"], ["POST", "/owners/"])).toEqual(["GET /owners/{id}", "ANY /owners"]);
    expect(reached(all, ["DELETE", "/owners/1"])).toEqual([]);
  });

  it("knows parts that may be missing", () => {
    for (const path of ["/users/:id?", "/users[/{id}]", "/users{/:id}"]) expect([reached([`GET ${path}`], ["GET", "/users"]), reached([`GET ${path}`], ["GET", "/users/7"]), reached([`GET ${path}`], ["GET", "/users/7/x"])]).toEqual([[`GET ${path}`], [`GET ${path}`], []]);
    expect(reached(["GET /archive[/{year}[/{month}]]"], ["GET", "/archive/2026/12"])).toHaveLength(1);
  });

  it("does not count a request for something that the original does not have", () => {
    expect(reached(["GET /posts/:id"], ["GET", "/posts/999", 404])).toEqual([]);
    expect(reached(["GET /posts/:id"], ["GET", "/posts/999", 404], ["GET", "/posts/1", 200])).toEqual(["GET /posts/:id"]);
  });

  it("knows a server that lies below an address which its source does not show", () => {
    expect(reached(["GET /users", "GET /users/:id"], ["GET", "/shop/api/users/1"])).toEqual(["GET /users/:id"]);
    // Here one route fits as it is, so the other request asks for something else.
    expect(reached(["GET /health", "GET /users"], ["GET", "/health"], ["GET", "/admin/users"])).toEqual(["GET /health"]);
  });

  it("does not take one list for another when nothing shows where a router is mounted", () => {
    const all = ["GET / routes/users.js:3 loose", "GET / routes/posts.js:3 loose"];
    expect(reachedBy([{ method: "GET", path: "/api/users" }], routes(...all)).size).toBe(1);
    // A route without a word of its own in a file that is no address, next to one whose file is.
    const open = ["GET /${key} src/plural.js:270 loose", "GET /${key}/:id src/plural.js:271 loose", "GET /:id src/users.js:3 loose"];
    expect(reached(open, ["GET", "/posts"], ["GET", "/posts/1"])).toEqual(["GET /${key}", "GET /${key}/:id"]);
    expect(reached(open, ["GET", "/users/1"])).toEqual(["GET /:id"]);
    expect([...reachedBy([{ method: "GET", path: "/api/users" }], routes(...all))][0]!.at).toBe("routes/users.js:3");
  });
});
