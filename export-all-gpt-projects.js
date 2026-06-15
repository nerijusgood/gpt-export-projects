/**
 * ChatGPT Project Conversation Exporter
 *
 * Exports conversations from ChatGPT Projects only.
 *
 * Security notes:
 * - Uses only same-origin ChatGPT endpoints.
 * - Does not send data to external services.
 * - Downloads JSON and Markdown files locally.
 * - Relies on undocumented internal ChatGPT APIs, so it may break.
 */

(async function exportChatGPTProjectConversations() {
  const CONFIG = {
    minDelayMs: 8_000,
    maxDelayMs: 15_000,
    maxRetries: 5,
    retryDelayMs: 10_000,
    rateLimitBaseWaitSeconds: 30,
    rateLimitStepSeconds: 15,
    outputJsonFile: "chatgpt_project_conversations.json",
    outputMarkdownFile: "chatgpt_project_conversations.md",
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const getRandomDelay = () =>
    CONFIG.minDelayMs + Math.random() * (CONFIG.maxDelayMs - CONFIG.minDelayMs);

  function logStep(message) {
    console.log(`\n${message}`);
  }

  function assertBrowserContext() {
    if (typeof window === "undefined" || typeof document === "undefined") {
      throw new Error("This script must be run in a browser console.");
    }
  }

  async function getAccessToken() {
    console.log("Getting ChatGPT access token...");

    const response = await fetch("/api/auth/session");

    if (!response.ok) {
      throw new Error(`Failed to read session: HTTP ${response.status}`);
    }

    const session = await response.json();
    const token = session?.accessToken;

    if (!token) {
      throw new Error("Access token was not found in the current session.");
    }

    console.log("Access token loaded.");
    return token;
  }

  function createApiClient(token) {
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    return async function apiGet(url, retries = CONFIG.maxRetries) {
      for (let attempt = 0; attempt < retries; attempt++) {
        try {
          const response = await fetch(url, { headers });

          if (response.status === 429) {
            const waitSeconds =
              CONFIG.rateLimitBaseWaitSeconds +
              attempt * CONFIG.rateLimitStepSeconds;

            console.warn(
              `Rate limited. Waiting ${waitSeconds}s before retry ${
                attempt + 1
              }/${retries}...`,
            );

            await sleep(waitSeconds * 1000);
            continue;
          }

          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }

          return await response.json();
        } catch (error) {
          const isLastAttempt = attempt === retries - 1;

          if (isLastAttempt) {
            throw error;
          }

          console.warn(
            `Request failed. Retry ${attempt + 1}/${retries}: ${error.message}`,
          );

          await sleep(CONFIG.retryDelayMs);
        }
      }

      return null;
    };
  }

  async function fetchProjects(apiGet) {
    logStep("[1/3] Fetching ChatGPT projects...");

    const sidebarData = await apiGet("/backend-api/gizmos/snorlax/sidebar");

    const projects = (sidebarData?.items ?? [])
      .map((item) => ({
        id: item.gizmo?.id ?? item.id,
        name: item.gizmo?.display?.name ?? item.title ?? "Untitled Project",
      }))
      .filter((project) => Boolean(project.id));

    console.log(
      `Found ${projects.length} project(s): ${projects
        .map((project) => project.name)
        .join(", ")}`,
    );

    return projects;
  }

  async function fetchProjectConversationList(apiGet, projects) {
    logStep("[2/3] Fetching project conversation lists...");

    const conversations = [];

    for (const project of projects) {
      console.log(`Project: ${project.name}`);

      let cursor = "0";

      while (cursor !== null && cursor !== undefined) {
        try {
          const url = `/backend-api/gizmos/${project.id}/conversations?cursor=${encodeURIComponent(
            cursor,
          )}`;

          const data = await apiGet(url);
          const items = data?.items ?? [];

          if (items.length === 0) {
            break;
          }

          for (const item of items) {
            conversations.push({
              ...item,
              _projectId: project.id,
              _projectName: project.name,
            });
          }

          cursor = data.cursor ?? null;

          if (cursor !== null && cursor !== undefined) {
            await sleep(getRandomDelay());
          }
        } catch (error) {
          console.warn(
            `Failed to fetch conversations for project "${project.name}": ${error.message}`,
          );
          break;
        }
      }
    }

    console.log(`Found ${conversations.length} project conversation(s).`);
    return conversations;
  }

  async function fetchConversationDetails(apiGet, conversations) {
    logStep("[3/3] Downloading full conversation content...");

    const details = [];
    let successCount = 0;
    let failureCount = 0;

    for (let index = 0; index < conversations.length; index++) {
      const conversation = conversations[index];
      const title = conversation.title ?? "Untitled";
      const projectName = conversation._projectName;

      console.log(
        `[${index + 1}/${conversations.length}] ${title} (${projectName})`,
      );

      try {
        const detail = await apiGet(`/backend-api/conversation/${conversation.id}`);

        if (!detail) {
          throw new Error("Empty response.");
        }

        details.push({
          ...detail,
          _source: `Project: ${projectName}`,
          _projectId: conversation._projectId,
          _projectName: projectName,
        });

        successCount++;
        console.log("Downloaded.");
      } catch (error) {
        failureCount++;
        console.warn(`Failed: ${error.message}`);
      }

      const hasMore = index < conversations.length - 1;

      if (hasMore) {
        const delay = getRandomDelay();
        console.log(`Waiting ${(delay / 1000).toFixed(1)}s...`);
        await sleep(delay);
      }
    }

    return {
      details,
      successCount,
      failureCount,
    };
  }

  function extractMessages(conversation) {
    const mapping = conversation?.mapping;

    if (!mapping) {
      return [];
    }

    const rootId = Object.entries(mapping).find(([, node]) => !node.parent)?.[0];

    if (!rootId) {
      return [];
    }

    const messages = [];
    const queue = [rootId];
    const visited = new Set();

    while (queue.length > 0) {
      const nodeId = queue.shift();

      if (!nodeId || visited.has(nodeId)) {
        continue;
      }

      visited.add(nodeId);

      const node = mapping[nodeId];

      if (!node) {
        continue;
      }

      const message = node.message;
      const role = message?.author?.role ?? "unknown";
      const parts = message?.content?.parts;

      if (Array.isArray(parts) && ["user", "assistant", "system", "tool"].includes(role)) {
        const content = parts
          .filter((part) => typeof part === "string")
          .join("\n")
          .trim();

        if (content) {
          messages.push({
            role,
            content,
            model: message.metadata?.model_slug ?? "",
          });
        }
      }

      if (Array.isArray(node.children)) {
        queue.push(...node.children);
      }
    }

    return messages;
  }

  function formatDateFromUnixTimestamp(timestamp) {
    if (!timestamp) {
      return "unknown";
    }

    try {
      return new Date(timestamp * 1000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
    } catch {
      return "unknown";
    }
  }

  function buildMarkdownExport(conversations) {
    let markdown = [
      "# ChatGPT Project Conversation Export",
      "",
      `Exported at: ${new Date().toISOString()}`,
      `Conversation count: ${conversations.length}`,
      "",
      "---",
      "",
    ].join("\n");

    for (const conversation of conversations) {
      const title = conversation.title ?? "Untitled";
      const source = conversation._source ?? "";
      const createdAt = formatDateFromUnixTimestamp(conversation.create_time);
      const messages = extractMessages(conversation);

      markdown += `# ${title}\n\n`;
      markdown += `**Source**: ${source} | **Created**: ${createdAt}\n\n`;

      for (const message of messages) {
        const labelByRole = {
          user: "User",
          assistant: "Assistant",
          system: "System",
          tool: "Tool",
        };

        const label = labelByRole[message.role] ?? message.role;
        const model = message.model ? ` (${message.model})` : "";

        markdown += `\n## ${label}${model}\n\n${message.content}\n\n`;
      }

      markdown += "\n---\n\n";
    }

    return markdown;
  }

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = filename;

    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    URL.revokeObjectURL(url);
  }

  function downloadExports(conversations) {
    const json = JSON.stringify(conversations, null, 2);
    const markdown = buildMarkdownExport(conversations);

    downloadFile(json, CONFIG.outputJsonFile, "application/json");
    downloadFile(markdown, CONFIG.outputMarkdownFile, "text/markdown");
  }

  try {
    assertBrowserContext();

    const token = await getAccessToken();
    const apiGet = createApiClient(token);

    const projects = await fetchProjects(apiGet);

    if (projects.length === 0) {
      console.log("No projects found. Nothing to export.");
      return;
    }

    const conversations = await fetchProjectConversationList(apiGet, projects);
    const { details, successCount, failureCount } = await fetchConversationDetails(
      apiGet,
      conversations,
    );

    downloadExports(details);

    console.log("\n" + "=".repeat(50));
    console.log("ChatGPT project conversation export complete.");
    console.log(`Successful downloads: ${successCount}`);
    console.log(`Failed downloads: ${failureCount}`);
    console.log("Downloaded files:");
    console.log(`- ${CONFIG.outputJsonFile}`);
    console.log(`- ${CONFIG.outputMarkdownFile}`);
    console.log("=".repeat(50));
  } catch (error) {
    console.error(`Export failed: ${error.message}`);
  }
})();
