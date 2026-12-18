"use strict";

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const CLASS_NAME = "RunJS";
const DEFAULT_MARGIN_X = 32;
const DEFAULT_MARGIN_Y = 64;
const OLLAMA_BASE_URL = "http://127.0.0.1:11434/api";
let SESSION = {};

const Settings = { Debug: false };

function formatLogArg(value) {
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;

  try {
    const seen = new WeakSet();
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return `${item}n`;
      if (item instanceof Error) {
        return { name: item.name, message: item.message, stack: item.stack };
      }
      if (item && typeof item === "object") {
        if (seen.has(item)) return "[Circular]";
        seen.add(item);
      }
      return item;
    }, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function log(level, ...args) {
  console[level](...args);
  if (!Settings.Debug) return;

  const message = args.map(formatLogArg).join(" ").slice(0, 131072);
  api.fetchApi("/shinich39/comfyui-run-js/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ level, message }),
  }).catch(() => {});
}

const ollama = {
  async models() {
    const res = await fetch(`${OLLAMA_BASE_URL}/tags`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`Ollama request failed: ${res.status} ${res.statusText}`);
    }

    const data = await res.json();
    const models = (data.models ?? []).map(model => model.name);
    log("log", "ollama.models()", models);
    return models;
  },
  async chat(modelName, prompt) {
    const res = await fetch(`${OLLAMA_BASE_URL}/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          {
            role: "user",
            content: prompt,
          },
        ],
        stream: false,
      }),
    });

    if (!res.ok) {
      throw new Error(`Ollama request failed: ${res.status} ${res.statusText}`);
    }

    const data = await res.json();
    const content = data.message?.content ?? "";
    log("log", "ollama.chat()", data);
    return content;
  },
};

// workflow_changed
;(() => {
  let prevId = app.graph?.id; // app.rootGraph?.id
  setInterval(async () => {
    const currId = app.graph?.id;
    if (prevId === currId) {
      return;
    }
    prevId = currId;
    await execNodes("workflow_changed", []);
  }, 100);
})();

async function execNodes(type, args) {
  for (const node of app.graph._nodes) {
    // Node type
    if (node.comfyClass !== CLASS_NAME) continue;
    
    // Bypass
    if (node.mode !== 0) continue;

    // Event
    if (node.widgets?.find(e => e.name === "event")?.value !== type) continue;

    await execNode(node, args);
  }
}

async function execNode(node, args = []) {
  try {
    if (!node.properties) {
      node.properties = {};
    }
    if (!node.properties.PROPS) {
      node.properties.PROPS = {};
    }
    if (!node.PROPS) {
      node.PROPS = node.properties.PROPS;
    }

    const SELF = node;
    const COMMAND = node.widgets?.find(e => e.name === "text")?.value;
    const PROPS = node.PROPS;
    const NODES = app.graph._nodes;
    const GROUPS = app.graph._groups;
    const LINKS = app.graph._links;
    const ARGS = args;

    const BATCH_COUNT = getBatchCount();
    const QUEUE_MODE = getQueueMode();

    const create = (className, values, options) => createComfyNode.apply(node, [className, values, options]);

    _onStart(node);

    try {
      const scriptConsole = Settings.Debug
        ? new Proxy(console, {
            get(target, property) {
              if (["log", "info", "debug", "warn", "error", "trace"].includes(property)) {
                return (...values) => log(property === "log" ? "log" : property, ...values);
              }
              const value = Reflect.get(target, property, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        : console;
      await eval(`(async (console) => {\n${COMMAND}\n})(scriptConsole)`);
    } catch(err) {
      log("error", err);
      showError(`#${node.id}: ${err.message}`);
    }

    _onEnd(node);
  } catch(err) {
    log("error", err);
  }
}

function _onStart(node) {
  if (node._btn?._state?.name) {
    node._btn._state.name = "Running...";
  } else if (node._btn?.name) {
    node._btn.name = "Running...";
  }
  node.setDirtyCanvas(true, true);
}

function _onEnd(node) {
  if (node._highlightTimer) {
    clearTimeout(node._highlightTimer);
  }

  node._highlightTimer = setTimeout(() => {
    if (node._btn?._state?.name) {
      node._btn._state.name = "Run";
    } else if (node._btn?.name) {
      node._btn.name = "Run";
    }
    node.setDirtyCanvas(true, true);
  }, 256);
}

function getQueueMode() {
  return app.extensionManager.queueSettings.mode;
}

function setQueueMode(v) {
  if (["disabled","instant","change"].indexOf(v) === -1) {
    throw new Error(`Queue mode must be "disabled", "instant" or "change"`);
  }
  app.extensionManager.queueSettings.mode = v;
}

function getBatchCount() {
  return app.extensionManager.queueSettings.batchCount;
}

function setBatchCount(v) {
  app.extensionManager.queueSettings.batchCount = v;
}

const createComfyNode = function(className, values, options) {
  values = values ?? {};
  options = { select: true, shiftY: 0, before: false, ...(options || {}) };
  const node = LiteGraph.createNode(className);
  if (!node) {
    throw new Error(`${className} not found.`);
  }

  if (node.widgets) {
    for (const [key, value] of Object.entries(values)) {
      const widget = node.widgets.find(e => e.name === key);
      if (widget) {
        widget.value = value;
      }
    }
  }

  app.graph.add(node);

  if (options.select) {
    app.canvas.selectNode(node, false);
  }

  putOnRight(node, this);
  moveToBottom(node);

  return node;
}

// methods

function sleep(delay) {
  return new Promise(function (resolve) {
    return setTimeout(resolve, delay);
  });
}

function showInfo(message = "", life = 5000) {
  app.extensionManager.toast.add({
    severity: "info",
    summary: "Information",
    detail: message,
    life,
  });
}

function showSuccess(message = "", life = 5000) {
  app.extensionManager.toast.add({
    severity: "success",
    summary: "Success",
    detail: message,
    life,
  });
}

function showWarn(message = "", life = 5000) {
  app.extensionManager.toast.add({
    severity: "warn",
    summary: "Warning",
    detail: message,
    life,
  });
}

function showError(message = "", life = 5000) {
  app.extensionManager.toast.add({
    severity: "error",
    summary: "Error",
    detail: message,
    life,
  });
}

const queryNode = function(node, query) {
  if (typeof query === "number") {
    return node.id == query;
  }
  if (typeof query === "string") {
    return node.title == query || node.comfyClass == query || node.type == query;
  }
  if (typeof query === "object") {
    return node.id == query.id;
  }
  return false;
}

const queryGroup = function(group, query) {
  // if (typeof query === "number") {
  //   return group.id == query;
  // }
  if (typeof query === "string") {
    return group.title === query;
  }
  if (typeof query === "object") {
    return group.id == query.id;
  }
  return false;
}

const $ = function(...args) {
  const groups = [], 
        nodes = [];

  for (const arg of args) {
    if (arg instanceof LGraphGroup) {
      arg.recomputeInsideNodes();
      groups.push(arg);
      continue;
    }

    const node = Node(arg);
    if (node) {
      nodes.push(node);
      continue;
    }

    const group = Group(arg);
    if (group) {
      groups.push(group);
    }
  }
  return [nodes, groups];
}

const Node = function(query, reverse) {
  if (!reverse) {
    for (let i = 0; i < app.graph._nodes.length; i++) {
      const n = app.graph._nodes[i];
      if (queryNode(n, query)) {
        return n;
      }
    }
  } else {
    for (let i = app.graph._nodes.length - 1; i >= 0; i--) {
      const n = app.graph._nodes[i];
      if (queryNode(n, query)) {
        return n;
      }
    }
  }
}

const Nodes = function(query, reverse) {
  const result = [];
  if (!reverse) {
    for (let i = 0; i < app.graph._nodes.length; i++) {
      const n = app.graph._nodes[i];
      if (queryNode(n, query)) {
        result.push(n);
      }
    }
  } else {
    for (let i = app.graph._nodes.length - 1; i >= 0; i--) {
      const n = app.graph._nodes[i];
      if (queryNode(n, query)) {
        result.push(n);
      }
    }
  }
  return result;
}

const Group = function(query, reverse) {
  if (!reverse) {
    for (let i = 0; i < app.graph._groups.length; i++) {
      const g = app.graph._groups[i];
      if (queryGroup(g, query)) {
        g.recomputeInsideNodes();
        return g;
      }
    }
  } else {
    for (let i = app.graph._groups.length - 1; i >= 0; i--) {
      const g = app.graph._groups[i];
      if (queryGroup(g, query)) {
        g.recomputeInsideNodes();
        return g;
      }
    }
  }
}

const Groups = function(query, reverse) {
  const result = [];
  if (!reverse) {
    for (let i = 0; i < app.graph._groups.length; i++) {
      const g = app.graph._groups[i];
      if (queryGroup(g, query)) {
        g.recomputeInsideNodes();
        result.push(g);
      }
    }
  } else {
    for (let i = app.graph._groups.length - 1; i >= 0; i--) {
      const g = app.graph._groups[i];
      if (queryGroup(g, query)) {
        g.recomputeInsideNodes();
        result.push(g);
      }
    }
  }
  return result;
}

const getValues = function(node) {
  node = Node(node);
  const result = {};
  if (node?.widgets) {
    for (const widget of node.widgets) {
      result[widget.name] = widget.value;
    }
  }
  return result;
}

const getValue = function(node, widgetName) {
  getValues(node)?.[widgetName];
}

const setValues = function(node, values) {
  node = Node(node);
  if (node.widgets) {
    for (const [key, value] of Object.entries(values)) {
      const widget = node.widgets.find(e => e.name === key);
      if (widget) {
        widget.value = value;
        node.setDirtyCanvas(true, true);
      }
    }
  }
}

const setValue = function(node, widgetName, value) {
  setValues(node, { [widgetName]: value });
}

/**
 * @returns {{ "originalName": "...","name": "image.png","subfolder": "","type": "input" }}
 */
const _uploadImage = async function(img, options = {}) {

  const imgToBlob = async (img) => {
    const response = await fetch(img.src);
    const blob = await response.blob();
    const url = new URL(img.src);
    const params = url.searchParams;
    const filename = params.get("filename");
    const subfolder = params.get("subfolder");
    const type = params.get("type");
    return {
      blob,
      filename,
      subfolder,
      type,
    }
  }

  const { blob, filename, subfolder, type } = await imgToBlob(img);

  const formData = new FormData();
  if (blob instanceof ArrayBuffer || blob instanceof Uint8Array) {
    formData.append("image", new Blob([blob]), filename);
  } else {
    formData.append("image", blob, filename);
  }
  // formData.append("type", blob.type);
  formData.append("subfolder", options.subfolder ?? "");
  formData.append("overwrite", options.override?.toString() ?? "true");

  const res = await fetch("/upload/image", {
    method: "POST",
    body: formData,
    // headers: {},
    // mode: "cors",
  });

  return {
    originalName: filename,
    ...await res.json(),
  }
}

const getImages = function(node) {
  node = Node(node);
  return node?.imgs ? [...node.imgs] : [];
}

const getLastImage = function(node) {
  node = Node(node);
  return node?.imgs?.[node.imgs.length - 1];
}

const setImage = async function(node, img) {
  node = Node(node);

  if (node?.type !== "LoadImage") {
    throw new Error("setImage() has supported LoadImage node only.");
    return;
  }

  function addToComboValues(widget, value) {
    if (!widget.options) widget.options = { values: [] }
    if (!widget.options.values) widget.options.values = []
    if (!widget.options.values.includes(value)) {
      widget.options.values.push(value)
    }
  }

  const widget = node.widgets[0]; // comboWidget

  const { name, subfolder, type } = await _uploadImage(img);

  widget.value = name;
  addToComboValues(widget, name);
  widget.callback?.(name); // re-render
  node.setDirtyCanvas(true, true);
}

const setHeaderColor = (node, color) => {
  node.color = color;
}

const unsetHeaderColor = (node) => {
  delete node.color;
}

const setBackgroundColor = (node, color) => {
  node.bgcolor = color;
}

const unsetBackgroundColor = (node) => {
  delete node.bgcolor;
}

const connect = function(outputNode, inputNode, outputName, inputName) {
  outputNode = Node(outputNode);
  inputNode = Node(inputNode);

  if (!outputName) {
    if (outputNode.outputs.length === 1) {
      outputName = outputNode.outputs[0].name;
    } else {
      for (const output of outputNode.outputs) {
        const outputType = output.type;
        for (const input of inputNode.inputs) {
          const inputType = input.type;
          if (outputType === inputType) {
            outputName = output.name;
            inputName = input.name;
            break;
          }
        }
      }
    }
  }

  if (!inputName) {
    inputName = outputName;
  }

  let output = outputName ? outputNode.outputs?.find(e => e.name === outputName) : null;
  let outputSlot;
  let input = inputName ? inputNode.inputs?.find(e => e.name === inputName) : null;
  let inputSlot;

  if (output) {
    outputSlot = outputNode.findOutputSlot(output.name);
    if (!input) {
      input = inputNode.inputs?.find(e => e.type === output.type);
      if (input) {
        inputSlot = inputNode.findInputSlot(input.name);
      }
    }
  }

  if (input) {
    inputSlot = inputNode.findInputSlot(input.name);
    if (!output) {
      output = outputNode.outputs?.find(e => e.type === input.type);
      if (output) {
        outputSlot = outputNode.findOutputSlot(output.name);
      }
    }
  }

  if (typeof inputSlot === "number" && typeof outputSlot === "number") {
    outputNode.connect(outputSlot, inputNode.id, inputSlot);
  }
}

const generateSeed = function() {
  const MIN_SEED = 0;
  const MAX_SEED = parseInt("0xffffffffffffffff", 16);
  const STEPS_OF_SEED = 10;
  let max = Math.min(1125899906842624, MAX_SEED);
  let min = Math.max(-1125899906842624, MIN_SEED);
  let range = (max - min) / (STEPS_OF_SEED / 10);
  return Math.floor(Math.random() * range) * (STEPS_OF_SEED / 10) + min;
}

const generateFloat = function(min, max) {
  if (typeof min !== "number") {
    min = Number.MIN_SAFE_INTEGER;
  }
  if (typeof max !== "number") {
    max = Number.MAX_SAFE_INTEGER;
  }
  return Math.random() * (max - min) + min;
}

const generateInt = function(min, max) {
  return Math.floor(generateFloat(min, max));
}

const generatePlots = function(...args) {
  // remove empty arrays
  args = args.filter((arg) => arg.length !== 0);

  const result = [],
    indexes = Array(args.length).fill(0);

  let isFinished = args.length === 0;

  const increase = function () {
    for (let i = args.length - 1; i >= 0; i--) {
      // decrease current index
      if (indexes[i] < args[i].length - 1) {
        indexes[i] += 1;
        return;
      }
      // reset current index
      indexes[i] = 0;
    }
    isFinished = true;
  };

  const getValues = function () {
    const result = [];
    for (let i = 0; i < args.length; i++) {
      result.push(args[i][indexes[i]]);
    }
    return result;
  };

  while (!isFinished) {
    result.push(getValues());
    increase();
  }

  return result;
}

const random = function(...args) {
  return args[generateInt(0, args.length)];
}

const bypass = function(...args) {
  const [nodes, groups] = $(...args);
  for (const node of nodes) {
    node.mode = 4;
  }

  for (const group of groups) {
    for (const node of group.nodes) {
      node.mode = 4;
    }
  }
}

const unbypass = function(...args) {
  const [nodes, groups] = $(...args);
  for (const node of nodes) {
    node.mode = 0;
  }
  for (const group of groups) {
    for (const node of group.nodes) {
      node.mode = 0;
    }
  }
}

const pin = function(...args) {
  const [nodes, groups] = $(...args);
  for (const node of nodes) {
    node.pin(true);
  }
  for (const group of groups) {
    for (const node of group.nodes) {
      node.pin(true);
    }
  }
}

const unpin = function(...args) {
  const [nodes, groups] = $(...args);
  for (const node of nodes) {
    node.pin(false);
  }
  for (const group of groups) {
    for (const node of group.nodes) {
      node.pin(false);
    }
  }
}

const remove = function(...args) {
  const [nodes, groups] = $(...args);
  for (const node of nodes) {
    app.graph.remove(node);    
  }
  for (const group of groups) {
    group.recomputeInsideNodes();
    app.graph.remove(group);
  }
}

const select = function(...args) {
  const [nodes, groups] = $(...args);
  for (const group of groups) {
    for (const node of group.nodes) {
      nodes.push(node);
    }
  }
  app.canvas.deselectAllNodes();
  app.canvas.selectNodes(nodes);
}

const getQueue = async function() {
  const res = await api.getQueue();
  return res.Running.length + res.Pending.length;
}

const run = async function() {
  await app.queuePrompt(0, getBatchCount());
}

const cancel = async function() {
  await api.interrupt();
}

const putOnLeft = function(targetNode, anchorNode) {
  targetNode = Node(targetNode);
  anchorNode = Node(anchorNode);
  targetNode.pos[0] = anchorNode.pos[0] - targetNode.size[0] - DEFAULT_MARGIN_X;
  targetNode.pos[1] = anchorNode.pos[1];
}

const putOnRight = function(targetNode, anchorNode) {
  targetNode = Node(targetNode);
  anchorNode = Node(anchorNode);
  targetNode.pos[0] = anchorNode.pos[0] + anchorNode.size[0] + DEFAULT_MARGIN_X;
  targetNode.pos[1] = anchorNode.pos[1];
}

const putOnTop = function(targetNode, anchorNode) {
  targetNode = Node(targetNode);
  anchorNode = Node(anchorNode);
  targetNode.pos[0] = anchorNode.pos[0];
  targetNode.pos[1] = anchorNode.pos[1] - targetNode.size[1] - DEFAULT_MARGIN_Y;
}

const putOnBottom = function(targetNode, anchorNode) {
  targetNode = Node(targetNode);
  anchorNode = Node(anchorNode);
  targetNode.pos[0] = anchorNode.pos[0];
  targetNode.pos[1] = anchorNode.pos[1] + anchorNode.size[1] + DEFAULT_MARGIN_Y;
}

const moveToRight = function(targetNode) {
  targetNode = Node(targetNode);
  let isChanged = true;
  while(isChanged) {
    isChanged = false;
    for (const node of app.graph._nodes) {
      if (node.id === targetNode.id) {
        continue;
      }
      const top = node.pos[1];
      const bottom = node.pos[1] + node.size[1];
      const left = node.pos[0];
      const right = node.pos[0] + node.size[0];
      const isCollisionX = left <= node.pos[0] + targetNode.size[0] && 
        right >= targetNode.pos[0];
      const isCollisionY = top <= node.pos[1] + targetNode.size[1] && 
        bottom >= targetNode.pos[1];

      if (isCollisionX && isCollisionY) {
        targetNode.pos[0] = right + DEFAULT_MARGIN_X;
        isChanged = true;
      }
    }
  }
}

const moveToBottom = function(targetNode) {
  targetNode = Node(targetNode);
  let isChanged = true;
  while(isChanged) {
    isChanged = false;
    for (const node of app.graph._nodes) {
      if (node.id === targetNode.id) {
        continue;
      }
      const top = node.pos[1];
      const bottom = node.pos[1] + node.size[1];
      const left = node.pos[0];
      const right = node.pos[0] + node.size[0];
      const isCollisionX = left <= targetNode.pos[0] + targetNode.size[0] && 
        right >= targetNode.pos[0];
      const isCollisionY = top <= targetNode.pos[1] + targetNode.size[1] && 
        bottom >= targetNode.pos[1];

      if (isCollisionX && isCollisionY) {
        targetNode.pos[1] = bottom + DEFAULT_MARGIN_Y;
        isChanged = true;
      }
    }
  }
}

const getX = function(node) {
  return Node(node).pos[0];
}

const getY = function(node) {
  return Node(node).pos[1];
}

const getWidth = function(node) {
  return Node(node).size[0];
}

const getHeight = function(node) {
  return Node(node).size[1];
}

const getRect = function(node) {
  node = Node(node);
  return [
    node.pos[0],
    node.pos[1],
    node.size[0],
    node.size[1],
  ];
} 

const setX = function(node, n) {
  node = Node(node);
  node.pos[0] = n;
}

const setY = function(node, n) {
  node = Node(node);
  node.pos[1] = n;
}

const setWidth = function(node, w) {
  node = Node(node);
  node.size[0] = w;
  node.onResize(node.size);
}

const setHeight = function(node, h) {
  node = Node(node);
  node.size[1] = h;
  node.onResize(node.size);
}

const setRect = function(node, [x, y, width, height]) {
  node = Node(node);
  if (typeof x !== "number") {
    x = getX(node);
  }
  if (typeof y !== "number") {
    y = getY(node);
  }
  if (typeof width !== "number") {
    width = getWidth(node);
  }
  if (typeof height !== "number") {
    height = getHeight(node);
  }
  node.pos[0] = x;
  node.pos[1] = y;
  node.size[0] = width;
  node.size[1] = height;
  node.onResize(node.size);
}

app.registerExtension({
	name: "shinich39.RunJS",
  settings: [
    {
      id: 'shinich39.RunJS.Debug',
      category: ['RunJS', 'Debug'],
      name: 'Debug',
      tooltip: 'Write debug logs to the Python terminal and browser console.',
      type: 'boolean',
      defaultValue: Settings.Debug,
      onChange: (value) => {
        Settings.Debug = value;
      }
    },
  ],
  setup() {

    // append event last of loading extensions
    setTimeout(async () => {
      const origQueuePrompt = api.queuePrompt;
      api.queuePrompt = async function(...args) {
        await execNodes("before_queued", args);
        const r = await origQueuePrompt.apply(this, arguments);
        return r;
      }
  
      api.addEventListener("promptQueued", async function(...args) {
        await execNodes("after_queued", args);
      });
  
      api.addEventListener("status", async function(...args) {
        await execNodes("status", args);
      });
  
      api.addEventListener("progress", async function(...args) {
        await execNodes("progress", args);
      });
  
      api.addEventListener("executing", async function(...args) {
        await execNodes("executing", args);
      });
  
      api.addEventListener("executed", async function(...args) {
        await execNodes("executed", args);
      });
  
      api.addEventListener("execution_start", async function(...args) {
        await execNodes("execution_start", args);
      });
  
      api.addEventListener("execution_success", async function(...args) {
        await execNodes("execution_success", args);
      });
  
      api.addEventListener("execution_error", async function(...args) {
        await execNodes("execution_error", args);
      });
  
      api.addEventListener("execution_cached", async function(...args) {
        await execNodes("execution_cached", args);
      });

      api.addEventListener('graphChanged', async function(...args) {
        await execNodes("graph_changed", args);
      });

      log("log", "[comfyui-run-js] initialized");

      await execNodes("comfyui_setup", []);
    }, 1024 * 3);
  },
  nodeCreated(node) {
    if (node.comfyClass === CLASS_NAME) {
      const b = node.addWidget("button", "Run", null, () => {}, { serialize: false, });
      b.computeSize = () => [0, 26];
      b.callback = async () => await execNode(node, []);
      node.run = async () => await execNode(node, []);
      node._btn = b;
    }
	},
});
