import Anthropic from "@anthropic-ai/sdk";
import { Elysia } from "elysia";

// ─── Config ───────────────────────────────────────────────────────────────────

/* Values defined in the .env file */
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const AWAITHUMAN_API_KEY = process.env.AWAITHUMAN_API_KEY;
const CALLBACK_URL_BASE = process.env.CALLBACK_URL_BASE;
/* Values defined in the .env file */

const AWAITHUMAN_API_BASE = "https://api.awaithuman.dev";
const AGENT_ID = "claude-refund-agent-01";
const CALLBACK_PORT = 4000;
const CALLBACK_URL = `${CALLBACK_URL_BASE}/resume`;

const client = new Anthropic({
  apiKey: ANTHROPIC_API_KEY,
});

// ─── Pending resolution map ───────────────────────────────────────────────────
// Maps task_id → resolve function. When the webhook fires, we resolve the
// matching promise and the agent loop continues.

const pendingEscalations = new Map<string, (resolution: ResolvedTask) => void>();

interface ResolvedTask {
  id: string; // task id
  status: string;
  resolution: string;
  resolvedBy: { id: string, name: string, email: string };
  resolvedAt: string;
  comment: string | null;
  metadata: Record<string, unknown>;
}

// ─── Webhook receiver ─────────────────────────────────────────────────────────
// Tiny Elysia server that receives callbacks from the AwaitHuman API.
// In production this would be your existing web server — just add a route.

const webhookServer = new Elysia()
  .post("/resume", ({ body }) => {
    console.log(JSON.stringify(body));
    const resolution = body as ResolvedTask;
    console.log(`\n📬 Webhook received for task ${resolution.id}`);
    console.log(`   Decision: ${resolution.resolution} by ${resolution.resolvedBy.email} at ${resolution.resolvedAt}`);
    if (resolution.comment) console.log(`   Comment:  ${resolution.comment}`);

    const resolve = pendingEscalations.get(resolution.id);
    if (resolve) {
      pendingEscalations.delete(resolution.id);
      resolve(resolution);
    } else {
      console.warn(`⚠️  No pending escalation found for task ${resolution.id}`);
    }

    return { received: true };
  })
  .listen(CALLBACK_PORT);

console.log(`🪝 Webhook receiver listening on ${CALLBACK_URL}`);

// ─── Escalation helper ────────────────────────────────────────────────────────
// Creates the task on the AwaitHuman API, registers a promise, and waits.
// The agent loop is suspended here until a human resolves the task.

async function awaitHuman(input: {
  title: string;
  context: string;
  options: string[];
  priority?: number;
  metadata?: Record<string, unknown>;
}): Promise<ResolvedTask> {
  const payload = {
    agentId: AGENT_ID,
    agentType: "Claude",
    callbackUrl: CALLBACK_URL,
    ...input,
  };

  console.log(`\n🔺 Escalating to human: "${input.title}"`);

  const res = await fetch(`${AWAITHUMAN_API_BASE}/escalate`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${AWAITHUMAN_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`AwaitHuman API error ${res.status}: ${err}`);
  }

  const { taskId, expiresAt } = await res.json();
  console.log(`   Task created: ${taskId}`);
  console.log(`   Expires at:   ${expiresAt}`);
  console.log(`   Waiting for human decision via webhook…`);

  // Return a promise that resolves when the webhook fires
  return new Promise<ResolvedTask>((resolve) => {
    pendingEscalations.set(taskId, resolve);
  });
}

// ─── The escalation tool definition ──────────────────────────────────────────
// Registered with Claude so it can call it when it needs human input.

const escalateTool: Anthropic.Tool = {
  name: "await_human",
  description: `
    Escalate a decision to a human reviewer when:
    - The action exceeds your authorised limits (monetary, data access, etc.)
    - The situation is ambiguous or high-risk
    - Policy explicitly requires human approval
    Always include enough context for the reviewer to decide without asking follow-up questions.
  `.trim(),
  input_schema: {
    type: "object" as const,
    required: ["title", "context", "options"],
    properties: {
      title: {
        type: "string",
        maxLength: 120,
        description: "One-line summary shown in the reviewer queue.",
      },
      context: {
        type: "string",
        description: "Full situation with all facts the reviewer needs. Markdown supported.",
      },
      options: {
        type: "array",
        items: { type: "string", maxLength: 60 },
        minItems: 1,
        maxItems: 8,
        description: "Choices available to the reviewer.",
      },
      priority: {
        type: "number",
        enum: [1, 2, 3, 4],
        description: "Urgency. 1 - Critical, 2 - High, 3 - Normal, 4 - Low. Defaults to 3 (Normal).",
      },
      metadata: {
        type: "object",
        description: "Any structured data needed to resume (IDs, amounts, etc.)",
      },
    },
  },
};

// ─── Agent loop ───────────────────────────────────────────────────────────────

async function runAgent(userMessage: string): Promise<string> {
  console.log(`\n${"─".repeat(60)}`);
  console.log(`👤 User: ${userMessage}`);
  console.log(`${"─".repeat(60)}`);

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: userMessage },
  ];

  const systemPrompt = `
You are a customer support agent for Acme Corp. You handle refund requests.

Rules you must follow:
- You can approve refunds up to $200 without escalation.
- Refunds over $200 MUST be escalated to a human reviewer via await_human.
- Always include the customer ID, order ID, requested amount, and reason in the escalation context.
- After receiving a human decision, explain it clearly and politely to the customer.
- If the human requests more info, ask the customer for it and then re-escalate.
  `.trim();

  // Agentic loop — runs until end_turn or we hit a stop condition
  while (true) {
    const response = await client.messages.create({
      model: "claude-opus-4-5",
      max_tokens: 1024,
      system: systemPrompt,
      tools: [escalateTool],
      messages,
    });

    console.log(`\n🤖 Claude (stop_reason: ${response.stop_reason})`);

    // Collect text blocks for logging
    const textBlocks = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text");
    if (textBlocks.length) {
      textBlocks.forEach((b) => console.log(`   ${b.text}`));
    }

    // Natural end — return the final text response
    if (response.stop_reason === "end_turn") {
      const finalText = textBlocks.map((b) => b.text).join("\n");
      return finalText;
    }

    // Tool use — find await_human calls
    if (response.stop_reason === "tool_use") {
      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
      );

      // Push assistant turn into history
      messages.push({ role: "assistant", content: response.content });

      // Process each tool call (usually just one, but handle multiple gracefully)
      const toolResults: Anthropic.ToolResultBlockParam[] = [];

      for (const toolUse of toolUseBlocks) {
        if (toolUse.name !== "await_human") {
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: JSON.stringify({ error: "Unknown tool" }),
          });
          continue;
        }

        const input = toolUse.input as {
          title: string;
          context: string;
          options: string[];
          priority?: number;
          metadata?: Record<string, unknown>;
        };

        // ⏸️  Agent pauses here — webhook will resume it
        const resolution = await awaitHuman(input);

        console.log(`\n✅ Resolution received — feeding back to Claude`);

        // Feed the human's decision back as a tool result
        toolResults.push({
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: JSON.stringify({
            resolution: resolution.resolution,
            resolved_by: resolution.resolvedBy,
            resolved_at: resolution.resolvedAt,
            comment: resolution.comment ?? null,
          }),
        });
      }

      // Push all tool results as a single user turn and continue the loop
      messages.push({ role: "user", content: toolResults });
      continue;
    }

    // Unexpected stop reason — bail out
    console.warn(`Unexpected stop_reason: ${response.stop_reason}`);
    break;
  }

  return "Agent loop ended unexpectedly.";
}

// ─── Demo ─────────────────────────────────────────────────────────────────────
// Simulates a customer request that will trigger an escalation.

async function main() {
  // Wait a tick for the webhook server to bind
  await Bun.sleep(100);

  const userRequest = `
    Hi, I need a refund for order #8812.
    I'm customer ID 42. The order was $750 and the product arrived damaged.
    I've been a customer for 3 years and never requested a refund before.
  `.trim();

  try {
    const agentReply = await runAgent(userRequest);
    console.log(`\n${"─".repeat(60)}`);
    console.log(`💬 Final agent reply to customer:\n`);
    console.log(agentReply);
    console.log(`${"─".repeat(60)}\n`);
  } catch (err) {
    console.error("Agent error:", err);
  } finally {
    // In a real server you'd keep both running. For this demo we stop after one request.
    webhookServer.stop();
    process.exit(0);
  }
}

main();
