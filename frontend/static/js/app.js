const state = {
  activeConversation: null,
  conversations: [],
  messages: [],
  documents: [],
  contextLimit: 20,
  contextUsage: 0,
  rag: null,
  loading: false,
  attachments: [],
};

const $ = (id) => document.getElementById(id);

function toast(message) {
  const element = $("toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove("show"), 3500);
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  let data = {};
  try { data = await response.json(); } catch (_) {}
  if (!response.ok) throw new Error(data.error || "The request failed.");
  return data;
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function renderMarkdown(value) {
  const escaped = escapeHtml(value);
  return escaped
    .replace(/```([\s\S]*?)```/g, "<pre><code>$1</code></pre>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}

function formatTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function bootstrap(conversationId) {
  const suffix = conversationId ? `?conversation_id=${conversationId}` : "";
  const data = await api("/api/bootstrap" + suffix);
  if (!state.activeConversation || state.activeConversation.id !== data.active_conversation.id) {
    state.attachments = [];
  }
  state.activeConversation = data.active_conversation;
  state.conversations = data.conversations;
  state.messages = data.messages;
  state.documents = data.documents;
  state.contextLimit = data.context_limit;
  state.contextUsage = data.context_usage;
  state.rag = data.rag;
  renderAll();
}

function renderAll() {
  renderConversations();
  renderMessages();
  renderDocuments();
  renderAttachments();
  renderSettings();
  $("chatTitle").textContent = state.activeConversation?.title || "New chat";
  $("chatSubtitle").textContent = `${state.contextLimit}-message context · RAG ${state.rag.enabled ? "on" : "off"}`;
  $("contextUsage").textContent = `Usage: ${state.contextUsage} / ${state.contextLimit}`;
  $("contextValue").textContent = `Context: ${state.contextLimit} messages`;
  $("contextSlider").value = state.contextLimit;
  $("contextInput").value = state.contextLimit;
  const progress = state.contextLimit ? Math.min(100, state.contextUsage / state.contextLimit * 100) : 0;
  $("contextProgress").style.width = progress + "%";
  document.querySelectorAll("[data-limit]").forEach((button) => {
    button.classList.toggle("selected", Number(button.dataset.limit) === state.contextLimit);
  });
}

function renderConversations() {
  const search = $("chatSearch").value.toLowerCase();
  const list = $("conversationList");
  list.innerHTML = "";
  $("conversationCount").textContent = state.conversations.length || "";
  state.conversations
    .filter((item) => item.title.toLowerCase().includes(search))
    .forEach((item) => {
      const button = document.createElement("button");
      button.className = "conversation-item" + (item.id === state.activeConversation.id ? " active" : "");
      button.textContent = item.title;
      button.onclick = () => bootstrap(item.id).catch((error) => toast(error.message));
      list.appendChild(button);
    });
}

function renderMessages() {
  const container = $("messages");
  container.innerHTML = "";
  if (!state.messages.length) {
    container.innerHTML = document.querySelector("#welcome")?.outerHTML || `
      <div class="welcome"><div class="welcome-mark">B</div><h1>How can I help you today?</h1>
      <p>Ask a general question or discuss your uploaded study materials.</p></div>`;
    attachSuggestionHandlers(container);
    return;
  }
  state.messages.forEach((item) => {
    const row = document.createElement("div");
    row.className = `message-row ${item.role}`;
    const sources = item.sources && item.sources.length
      ? `<div class="sources"><strong>Sources:</strong> ${item.sources.map((source) => escapeHtml(source.name + (source.page ? ` · page ${source.page}` : ""))).join(", ")}</div>`
      : "";
    const actions = item.role === "assistant"
      ? `<div class="message-actions"><button data-copy="${item.id}">Copy</button><button data-regenerate="${item.id}">Regenerate</button></div>`
      : "";
    row.innerHTML = `
      <div class="message">
        <div class="message-meta"><span>${item.role === "user" ? "You" : "Bloom"}</span><span>${formatTime(item.created_at)}</span></div>
        <div class="message-content">${renderMarkdown(item.content)}</div>
        ${sources}${actions}
      </div>`;
    container.appendChild(row);
  });
  container.scrollTop = container.scrollHeight;
  container.querySelectorAll("[data-copy]").forEach((button) => button.onclick = () => copyMessage(Number(button.dataset.copy)));
  container.querySelectorAll("[data-regenerate]").forEach((button) => button.onclick = () => regenerate());
}

function attachSuggestionHandlers(container) {
  container.querySelectorAll("[data-prompt]").forEach((button) => {
    button.onclick = () => {
      $("messageInput").value = button.dataset.prompt;
      $("messageInput").dispatchEvent(new Event("input"));
      $("messageInput").focus();
    };
  });
}

function copyMessage(id) {
  const message = state.messages.find((item) => item.id === id);
  if (!message) return;
  navigator.clipboard.writeText(message.content).then(() => toast("Response copied."));
}

async function regenerate() {
  if (state.loading) return;
  const lastUser = [...state.messages].reverse().find((item) => item.role === "user");
  if (!lastUser) return;
  await sendMessage(lastUser.content, true);
}

function renderDocuments() {
  const list = $("documentList");
  list.innerHTML = "";
  if (!state.documents.length) {
    list.innerHTML = '<div class="hint">No documents uploaded for this conversation.</div>';
    return;
  }
  state.documents.forEach((document) => {
    const row = documentElement(document);
    list.appendChild(row);
  });
}

function documentElement(document) {
  const row = globalThis.document.createElement("div");
  row.className = "document-item";
  const status = document.status === "ready"
    ? `Ready · ${document.chunk_count} chunks`
    : document.status === "processing" ? "Processing..." : `Error · ${document.error || "Processing failed"}`;
  row.innerHTML = `<span>${escapeHtml(document.name)}</span><span class="status-${document.status}">${escapeHtml(status)}</span><button>Delete</button>`;
  row.querySelector("button").onclick = async () => {
    if (!confirm(`Delete ${document.name}?`)) return;
    try {
      await api(`/api/documents/${document.id}`, { method: "DELETE" });
      await bootstrap(state.activeConversation.id);
      toast("Document deleted.");
    } catch (error) { toast(error.message); }
  };
  return row;
}

function renderAttachments() {
  const list = $("attachmentList");
  list.innerHTML = "";
  state.attachments.forEach((attachment, index) => {
    const chip = document.createElement("span");
    chip.className = "attachment-chip";
    chip.textContent = attachment.name + (attachment.status === "error" ? " - failed" : " - ready");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = " ×";
    remove.style.border = "0";
    remove.style.background = "transparent";
    remove.onclick = async () => {
      if (attachment.id) {
        try {
          await api(`/api/documents/${attachment.id}`, { method: "DELETE" });
          await bootstrap(state.activeConversation.id);
        } catch (error) {
          toast(error.message);
        }
      }
      state.attachments.splice(index, 1);
      renderAttachments();
    };
    chip.appendChild(remove);
    list.appendChild(chip);
  });
}

function renderSettings() {
  $("ragEnabled").checked = state.rag.enabled;
  $("chunkSize").value = state.rag.chunk_size;
  $("chunkOverlap").value = state.rag.chunk_overlap;
  $("topK").value = state.rag.top_k;
  $("threshold").value = state.rag.similarity_threshold;
}

function showPanel(panel) {
  ["chat", "context", "rag"].forEach((name) => {
    $(`${name}Panel`).classList.toggle("hidden", name !== panel);
  });
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.panel === panel));
  $("sidebar").classList.remove("open");
  document.body.classList.remove("sidebar-open");
}

function setSidebarOpen(isOpen) {
  $("sidebar").classList.toggle("open", isOpen);
  document.body.classList.toggle("sidebar-open", isOpen);
}

async function createConversation() {
  try {
    const conversation = await api("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "New chat" }),
    });
    await bootstrap(conversation.id);
    showPanel("chat");
  } catch (error) { toast(error.message); }
}

async function sendMessage(message, regenerate = false) {
  if (state.loading) return;
  state.loading = true;
  $("sendButton").disabled = true;
  $("composerStatus").textContent = "Bloom is thinking...";
  const loadingRow = document.createElement("div");
  loadingRow.className = "message-row assistant";
  loadingRow.id = "loadingMessage";
  loadingRow.innerHTML = '<div class="message"><div class="loading-dots">Thinking</div></div>';
  $("messages").appendChild(loadingRow);
  $("messages").scrollTop = $("messages").scrollHeight;

  try {
    const data = await api("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: state.activeConversation.id,
        message,
        regenerate,
      }),
    });
    $("loadingMessage")?.remove();
    await bootstrap(state.activeConversation.id);
    state.contextLimit = data.context_limit;
    state.contextUsage = data.context_usage;
  } catch (error) {
    $("loadingMessage")?.remove();
    toast(error.message);
  } finally {
    state.loading = false;
    $("composerStatus").textContent = "";
    $("sendButton").disabled = !$("messageInput").value.trim();
  }
}

async function uploadFiles(files) {
  if (!files.length) return;
  const form = new FormData();
  form.append("conversation_id", state.activeConversation.id);
  [...files].forEach((file) => form.append("files", file));
  $("composerStatus").textContent = "Uploading and processing...";
  try {
    const data = await api("/api/documents/upload", { method: "POST", body: form });
    data.documents.forEach((item) => {
      if (item.status === "ready") {
        state.attachments.push({ id: item.id, name: item.name, status: "ready" });
      }
    });
    renderAttachments();
    if (!data.documents.some((item) => item.status === "ready")) {
      data.documents.forEach((item) => state.attachments.push({ name: item.name, status: "error", error: item.error }));
      renderAttachments();
    }
    await bootstrap(state.activeConversation.id);
    const failed = data.documents.filter((item) => item.status === "error");
    toast(failed.length ? failed.map((item) => `${item.name}: ${item.error}`).join(" ") : "Document processing complete.");
  } catch (error) { toast(error.message); }
  finally { $("composerStatus").textContent = ""; }
}

function setContextLimit(limit) {
  api("/api/settings/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context_limit: limit }),
  }).then((data) => {
    state.contextLimit = data.context_limit;
    renderAll();
  }).catch((error) => toast(error.message));
}

document.addEventListener("DOMContentLoaded", () => {
  bootstrap().catch((error) => toast(error.message));
  $("newChatButton").onclick = createConversation;
  $("chatSearch").oninput = renderConversations;
  $("openSidebar").onclick = () => setSidebarOpen(true);
  $("closeSidebar").onclick = () => setSidebarOpen(false);
  $("sidebarBackdrop").onclick = () => setSidebarOpen(false);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setSidebarOpen(false);
  });
  document.querySelectorAll(".nav-item").forEach((item) => item.onclick = () => showPanel(item.dataset.panel));
  document.querySelectorAll("[data-back]").forEach((button) => button.onclick = () => showPanel(button.dataset.back));

  const input = $("messageInput");
  input.oninput = () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
    $("sendButton").disabled = !input.value.trim() || state.loading;
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (input.value.trim()) $("chatForm").requestSubmit();
    }
  };
  $("chatForm").onsubmit = (event) => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || state.loading) return;
    input.value = "";
    input.style.height = "auto";
    sendMessage(message);
  };

  $("attachButton").onclick = () => $("fileInput").click();
  $("fileInput").onchange = () => uploadFiles($("fileInput").files);
  $("browseDocuments").onclick = () => $("ragFileInput").click();
  $("ragFileInput").onchange = () => uploadFiles($("ragFileInput").files);

  const dropZone = $("dropZone");
  ["dragenter", "dragover"].forEach((name) => dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragging");
  }));
  ["dragleave", "drop"].forEach((name) => dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragging");
  }));
  dropZone.ondrop = (event) => uploadFiles(event.dataTransfer.files);

  document.querySelectorAll("[data-limit]").forEach((button) => button.onclick = () => setContextLimit(Number(button.dataset.limit)));
  $("contextSlider").oninput = () => {
    $("contextInput").value = $("contextSlider").value;
  };
  $("contextSlider").onchange = () => setContextLimit(Number($("contextSlider").value));
  $("contextInput").onchange = () => setContextLimit(Math.max(1, Math.min(100, Number($("contextInput").value))));

  $("saveRag").onclick = async () => {
    try {
      await api("/api/settings/rag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: state.activeConversation.id,
          enabled: $("ragEnabled").checked,
          chunk_size: Number($("chunkSize").value),
          chunk_overlap: Number($("chunkOverlap").value),
          top_k: Number($("topK").value),
          similarity_threshold: Number($("threshold").value),
        }),
      });
      await bootstrap(state.activeConversation.id);
      toast("RAG settings saved.");
    } catch (error) { toast(error.message); }
  };

  $("ragEnabled").onchange = async () => {
    try {
      await api("/api/settings/rag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: state.activeConversation.id, enabled: $("ragEnabled").checked }),
      });
      await bootstrap(state.activeConversation.id);
    } catch (error) { toast(error.message); }
  };

  $("renameChat").onclick = async () => {
    const title = prompt("Rename conversation", state.activeConversation.title);
    if (!title) return;
    try {
      await api(`/api/conversations/${state.activeConversation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      await bootstrap(state.activeConversation.id);
    } catch (error) { toast(error.message); }
  };
  $("deleteChat").onclick = async () => {
    if (!confirm("Delete this conversation and its documents?")) return;
    try {
      await api(`/api/conversations/${state.activeConversation.id}`, { method: "DELETE" });
      await bootstrap();
    } catch (error) { toast(error.message); }
  };
  $("exportMenu").onclick = () => {
    const choice = prompt("Export format: txt, json, or md", "txt");
    if (!choice) return;
    const format = ["txt","json","md"].includes(choice.toLowerCase()) ? choice.toLowerCase() : "txt";
    window.location.href = `/api/export/${state.activeConversation.id}?format=${format}`;
  };
});
