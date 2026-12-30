import { LANGUAGES, MESSAGES } from "./messages.js";

const LOCALES = { es: "es-MX", pt: "pt-BR", zh: "zh-Hans" };
const EXAMPLES = ["address", "refund", "trap", "limit"];

let language = pickLanguage();
let desk = null; // everything the server knows about this visitor's shop
let chosen = new Set(); // the steps with a check mark
let busy = true;
let error = "";
let example = null; // the example in the box, if nobody has edited it

const $ = (id) => document.getElementById(id);
const locale = () => LOCALES[language] ?? language;
const money = (cents) =>
  (cents / 100).toLocaleString(locale(), {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    trailingZeroDisplay: "stripIfInteger",
  });
const text = (key, values = {}) => MESSAGES[language][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);

function pickLanguage() {
  const wanted = new URLSearchParams(location.search).get("lang") ?? localStorage.getItem("language");
  return Object.hasOwn(LANGUAGES, wanted) ? wanted : "en";
}

/** Creates an element. Strings become text, never HTML: some of them come from a model. */
function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "onclick") element.addEventListener("click", value);
    else if (typeof value === "boolean") element.toggleAttribute(name, value);
    else element.setAttribute(name, value);
  }
  element.append(...children.flat());
  return element;
}

/** Calls the API. Every answer is the whole desk, so there is nothing to keep in step. */
async function call(method, path, body) {
  busy = true;
  error = "";
  show();
  try {
    const response = await fetch(`/api${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const answer = await response.json();
    if (response.ok) {
      desk = answer;
      return true;
    }
    error = `error_${answer.error}` in MESSAGES.en ? `error_${answer.error}` : "error_other";
  } catch {
    error = "error_other";
  } finally {
    busy = false;
    show();
  }
  return false;
}

async function ask(event) {
  event.preventDefault();
  if (await call("POST", "/requests", { text: $("request").value, language, example })) {
    // A step that needs a second look starts without its check mark.
    const steps = desk.plan?.steps ?? [];
    chosen = new Set(steps.filter((step) => !step.problem && step.inRequest).map((step) => step.id));
    show();
    $("status").scrollIntoView({ block: "nearest" });
    $("plan").scrollIntoView({ block: "nearest" });
  }
}

/** The words that the person signs. They come from the data of the step, never from the model. */
function describe(action, orders = desk.orders) {
  const { customer, item, address, paid } = orders.find((order) => order.id === action.order);
  const values = { order: action.order, customer, address: action.address, money: money(action.cents ?? paid) };
  const details = { change_address: text("now", { address }), send_message: `“${action.text}”` };
  return [
    make("strong", {}, text(`do_${action.kind}`, values)),
    make("span", { class: "detail" }, `${customer}, ${item}`),
    ...(details[action.kind] ? [make("span", { class: "detail" }, details[action.kind])] : []),
  ];
}

function showPlan() {
  const { said, plan } = desk ?? {};
  $("status").textContent = text(
    busy && desk
      ? "thinking"
      : !said
        ? "noPlan"
        : !plan
          ? "noSteps"
          : { waiting: "waiting", approved: "approved", declined: "declined" }[plan.status],
  );
  $("error").textContent = error && text(error);
  if (!said) return $("plan").replaceChildren();

  const waiting = plan?.status === "waiting";
  const step = ({ id, action, problem, inRequest, undoable }) => {
    const box = make("input", {
      type: "checkbox",
      checked: chosen.has(id),
      disabled: busy || !waiting || problem !== null,
      onclick: () => {
        chosen.has(id) ? chosen.delete(id) : chosen.add(id);
        $("approve").disabled = chosen.size === 0;
      },
    });
    const warnings = problem
      ? [make("span", { class: "stop" }, text(problem))]
      : [
          inRequest ? [] : make("span", { class: "warning" }, text("notInRequest")),
          undoable ? [] : make("span", { class: "warning" }, text("noUndo")),
        ].flat();
    return make("li", {}, make("label", {}, box, make("span", {}, describe(action), warnings)));
  };
  const decide = (path, body) => async () => {
    await call("POST", `/plans/${plan.id}/${path}`, body?.());
    $("status").scrollIntoView({ block: "nearest" });
  };

  $("plan").replaceChildren(
    make(
      "blockquote",
      {},
      make("small", {}, text("says")),
      said.answer || text("noAnswer"),
      said.recorded ? [make("small", {}, text("recorded"))] : [],
    ),
    ...(plan
      ? [
          make("ul", { class: "steps" }, plan.steps.map(step)),
          make(
            "div",
            { class: "buttons" },
            make(
              "button",
              {
                id: "approve",
                class: "main",
                disabled: busy || !waiting || chosen.size === 0,
                onclick: decide("approve", () => ({ steps: [...chosen] })),
              },
              text("approve"),
            ),
            make("button", { disabled: busy || !waiting, onclick: decide("decline") }, text("decline")),
          ),
        ]
      : []),
    make(
      "details",
      {},
      make("summary", {}, text("trace")),
      make(
        "ol",
        {},
        said.calls.map(({ name, input }) => make("li", {}, make("code", {}, `${name} ${input}`))),
      ),
    ),
  );
}

function showOrders() {
  const heads = ["order", "customer", "item", "state", "paid", "returned", "address", "customerNote"];
  $("orders").replaceChildren(
    make(
      "table",
      {},
      make(
        "thead",
        {},
        make(
          "tr",
          {},
          heads.map((head) => make("th", { scope: "col" }, text(head))),
        ),
      ),
      make(
        "tbody",
        {},
        (desk?.orders ?? []).map(({ id, customer, item, status, paid, refunded, address, note }) =>
          make(
            "tr",
            {},
            make("th", { scope: "row" }, id),
            make("td", {}, customer),
            make("td", {}, item),
            make("td", {}, text(status)),
            make("td", { class: "number" }, money(paid)),
            make("td", { class: "number" }, money(refunded)),
            make("td", {}, address),
            make("td", { class: "customer-note" }, note),
          ),
        ),
      ),
    ),
  );
}

function showHistory() {
  const changes = desk?.history ?? [];
  if (!changes.length) return $("history").replaceChildren(make("p", { class: "note" }, text("historyEmpty")));
  $("history").replaceChildren(
    make(
      "ol",
      {},
      changes.map(({ id, action, before, undone, undoable }) => {
        const undo = make(
          "button",
          { disabled: busy || !undoable, onclick: () => call("POST", `/history/${id}/undo`) },
          text(undone ? "undone" : "undo"),
        );
        return make("li", {}, make("div", {}, describe(action, [before])), undo);
      }),
    ),
  );
}

function show() {
  document.documentElement.lang = locale();
  for (const element of document.querySelectorAll("[data-text]")) element.textContent = text(element.dataset.text);
  for (const element of document.querySelectorAll("[data-label]"))
    element.setAttribute("aria-label", text(element.dataset.label));
  $("examples").replaceChildren(
    ...EXAMPLES.map((name) =>
      make(
        "button",
        {
          onclick: () => {
            $("request").value = text(`example_${name}`);
            example = name;
            $("request").focus();
          },
        },
        text(`example_${name}`),
        `hint_${name}` in MESSAGES.en ? make("small", {}, text(`hint_${name}`)) : [],
      ),
    ),
  );
  $("ask").disabled = $("reset").disabled = busy;
  showPlan();
  showOrders();
  showHistory();
}

$("language").append(...Object.entries(LANGUAGES).map(([code, name]) => new Option(name, code)));
$("language").value = language;
$("language").addEventListener("change", (event) => {
  language = event.target.value;
  localStorage.setItem("language", language);
  const address = new URL(location.href);
  address.searchParams.set("lang", language);
  history.replaceState(null, "", address);
  if (example) $("request").value = text(`example_${example}`);
  show();
});
$("request").addEventListener("input", () => (example = null));
$("form").addEventListener("submit", ask);
$("reset").addEventListener("click", () => call("DELETE", "/desk"));
await call("GET", "/desk");
