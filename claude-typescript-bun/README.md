# AwaitHuman Example with Claude + TypeScript + Bun

This example shows how to use AwaitHuman.dev with Claude. It uses TypeScript on Bun framework.

## What does it do?

1. Starts a web server to listen to incoming webhook calls from AwaitHuman.dev with resolution.

1. Creates an await_human tool which would call the AwaitHuman.dev API to queue the decision making by a human. The tool is passed to the LLM to be called whenever a need arises.

1. Runs a mock agent that gets a mock request from a customer asking for a refund. LLM determines that the requested refund amount is above the auto approval threshold and calls the await_human tool to escalate to a human.

1. The web server and the mock agent closes after a resolution webhook call is received from AwaitHuman.dev.

## How it works?

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Your Bun Agent Loop
    participant Anthropic as Claude API
    participant AH as AwaitHuman.dev
    participant Human as Reviewer Dashboard

    Agent->>Anthropic: Customer wants $750 refund
    Anthropic-->>Agent: Stop Reason: tool_use (await_human)
    Agent->>AH: POST /escalate (Provides callback URL)
    Agent->>Agent: Pause loop (Pending Promise)
    Human->>AH: Approves/Denies Request
    AH->>Agent: POST /resume Webhook Webserver
    Agent->>Agent: Resolves Promise & resumes loop
    Agent->>Anthropic: Feeds human decision back to Claude
    Anthropic-->>Agent: Final customer response text
```

## How to run it locally?

1. Rename the `.env.example` file to `.env.local`.

1. [Get a Claude API key](https://platform.claude.com/settings/keys) and add it to `ANTHROPIC_API_KEY` in `.env.local`.

1. [Get an AwaitHuman.dev API key](https://app.awaithuman.dev/settings/keys) and add it to `AWAITHUMAN_API_KEY` in `.env.local`.

1. Download and start an API gateway tool like [ngrok](https://ngrok.com/) to divert webhook call from AwaitHuman.dev to your local machine on port 4000 (e.g., `ngrok http 4000`).

1. Add the public URL from the API gatway (e.g., `https://xxxx.ngrok-free.app`) to `CALLBACK_URL_BASE` in `.env.local`. *Note*: Do not include a trailing slash or `/resume` path.

1. Install the dependencies with `bun install`. 

1. Execute `bun run dev` command.

**Once you run it** — 

- The agent will send the "customer" request to Claude which will determine that the request requires a human agent intervention. 
- The agent will send the request to AwaitHuman.dev for human resolution, wait for the webhook call and pause the execution.
- You should go to app.awaithuman.dev dashboard which will show the task awaiting resolution. Resolve it by adding comment and clicking one of the buttons.
- AwaitHuman.dev will call the webhook/callback URL, the agent will print the decision, generate a response for the customer and resume the execution (which ends the program by calling webhookServer.stop() and process.exit(0)).

## Expected Output

When you run the script, your terminal should print the following lifecycle trace:

```text
🪝 Webhook receiver listening on [https://xxxx.ngrok-free.app/resume](https://xxxx.ngrok-free.app/resume)
────────────────────────────────────────────────────────────
👤 User: Hi, I need a refund for order #8812...
────────────────────────────────────────────────────────────

🤖 Claude (stop_reason: tool_use)
   I need to escalate this refund request...

🔺 Escalating to human: "Refund Request Approval - Order #8812"
   Task created: task_01j...
   Expires at:   2026-...
   Waiting for human decision via webhook…

📬 Webhook received for task task_01j...
   Decision: APPROVED by reviewer@company.com
   Comment:  Valid customer history, approved.

✅ Resolution received — feeding back to Claude

🤖 Claude (stop_reason: end_turn)

────────────────────────────────────────────────────────────
💬 Final agent reply to customer:
I have successfully processed your refund of $750...
────────────────────────────────────────────────────────────
```

## Note

### Stateless Persistence

`pendingEscalations` function in the example is currently a fast, in-memory Map. In a distributed/serverless production microservices, you should persist this state or use a persistent workflow framework (like Temporal) or a Redis database to re-hydrate the agent conversation loop context when webhooks fire.

## AwaitHuman API Documentation

(https://api.awaithuman.dev/docs)

## Claude API Documentation

(https://docs.anthropic.com/claude/reference)
