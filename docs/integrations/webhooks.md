[Español](../es/integrations/webhooks.md)

# Webhooks

A webhook tells another application when something happens to your workspace's tasks: Ocicat sends a signed `POST` with a JSON body to the address you choose. Use it to post in a chat, trigger an automation or keep another system in sync.

This guide covers how to create them, what your servers receive and how to check that a notice comes from your Ocicat. **Agent** webhooks (the notice that wakes an agent when a task is assigned to it) are something else and are explained in Settings → Agents & MCP.

## Create a webhook

Only a workspace admin does it, from the browser (Settings → Integrations → Webhooks → **Add webhook**). An access token cannot: tokens do not administer.

1. **Address (URL).** It has to start with `https://`. For tests on your network you can use `http://` or a private address, but only if an installation administrator marks the webhook as **Local network**. The mark only opens private networks: Ocicat never calls itself or blocked addresses (such as cloud metadata ones), whether the webhook is marked or not.
2. **Events.** Tick the ones you want to receive (below).
3. **Projects.** All of them (also the ones you create later) or only some.
4. Press **Create webhook**. You will see the **secret** (`whsec_…`) **only once**: copy it now. You check the signature with it. If you lose it, use **Rotate secret**: the old one stops working at once and pending deliveries are signed with the new one too.

A workspace can have up to **20** webhooks.

**IPv6-only networks behind NAT64.** The address filter also judges an IPv6 address by the IPv4 address a NAT64 gateway would translate it to, when it has the exact RFC 6052 form: the well-known prefix `64:ff9b::/96`, any `/96` prefix, and the addresses a DNS64 server synthesises (bits 64-71 and the bytes after the IPv4 address zero). Addresses in `64:ff9b:1::/48` are always refused. A gateway with its own `/32` to `/64` prefix may also translate addresses whose bits 64-71 or trailing bytes are not zero, and Ocicat cannot tell those from ordinary public hosts. If Ocicat runs on an IPv6-only network behind such a gateway, do not rely on the filter alone: block private, loopback, link-local and cloud metadata ranges at the network level (in the gateway or a firewall) for traffic from Ocicat.

## Events

| Event                 | When                                                                          |
| --------------------- | ----------------------------------------------------------------------------- |
| `task.created`        | Someone creates a task, also through the API or an agent.                     |
| `task.updated`        | Something about a task changes; the notice carries `changes` with the fields. |
| `task.status_changed` | A task moves to another status (a `task.updated` with `status` arrives too).  |
| `task.deleted`        | A task goes to the trash.                                                     |
| `task.restored`       | A task comes back from the trash.                                             |
| `comment.created`     | Someone comments on a task; the notice does not carry the text.               |

There is also `ping`, which is only sent when you press **Test**.

A new task only sends `task.created` (no `task.updated` alongside). A change of several things at once sends **one** `task.updated` that names them all. The possible names in `changes` are: `title`, `description`, `status`, `priority`, `estimate`, `start_date`, `due_date`, `parent`, `type`, `epic`, `cycle`, `milestone`, `assignees`, `labels`, `relations`, `attachments`, `fields` and `links`.

`links` appears when a GitHub pull request or commit is linked to the task, or when one of those links changes state (for example from open to merged). See the [GitHub](github.md) guide.

## What you receive

A `POST` request with `Content-Type: application/json` and these headers:

| Header             | What it says                                                                |
| ------------------ | --------------------------------------------------------------------------- |
| `ocicat-signature` | The signature, in the form `t=<seconds>,v1=<signature>`.                    |
| `ocicat-event`     | The event: `task.created`, `comment.created`, `ping`…                       |
| `ocicat-delivery`  | The identifier of **this delivery**. It changes if you press **Redeliver**. |
| `user-agent`       | `Ocicat-Webhook`.                                                           |

The body carries only references, never descriptions or comment texts:

```json
{
	"id": "0001c9f0-example",
	"event": "task.updated",
	"at": 1790000000000,
	"workspaceId": "ws_1",
	"projectId": "prj_1",
	"actor": { "id": "usr_1", "name": "Ana", "kind": "person" },
	"task": {
		"id": "tsk_1",
		"ref": "OCI-12",
		"title": "Fix the login",
		"url": "https://board.example.com/w/acme/t/OCI-12",
		"status": { "id": "sts_1", "name": "In progress", "category": "started" },
		"priority": "high",
		"assigneeIds": ["usr_2"]
	},
	"changes": ["status", "assignees"]
}
```

- `id` identifies the **happening**: it is the same if you redeliver it. Use it so you do not process the same thing twice.
- `at` is milliseconds since 1970.
- `actor` is who made the change; it is `null` when the system made it.
- `comment.created` adds `comment: { "id", "url" }`.
- `ping` carries no `task` and its `projectId` is `null`.
- To read the whole task, open `task.url` or query it with the API.

Ocicat builds the body **when it sends it**, with the permissions of whoever created the webhook. If that person no longer exists, is disabled or can no longer see the task, the delivery is marked **Skipped** and nothing is sent.

## Check the signature

Always check the signature: without it, anyone who knows your address could fake notices.

The signature is an HMAC-SHA256, in hexadecimal, of the text `t.body` (the seconds, a dot and the body **exactly as it arrived**) with the webhook's secret.

1. Read the **raw** body before parsing it as JSON. If you convert it and write it out again, the bytes change and the signature does not match.
2. Compute the signature with your secret and compare it with `v1` **in constant time**.
3. Reject notices whose `t` is more than 5 minutes off: that way nobody can replay an old one.

### Node

This example works as it is with Node 18 or newer, with no dependencies. `verifyOcicatSignature` checks the signature; `receiver` is a complete server that uses it and avoids processing the same happening twice.

```js
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

/** `header` is the value of ocicat-signature; `rawBody`, the untouched body (Buffer or string). */
export function verifyOcicatSignature(
	secret,
	header,
	rawBody,
	nowMs = Date.now(),
) {
	const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header ?? ""));
	if (!m) return false;
	if (Math.abs(nowMs / 1000 - Number(m[1])) > 300) return false;
	const expected = createHmac("sha256", secret)
		.update(`${m[1]}.`)
		.update(rawBody)
		.digest();
	return timingSafeEqual(Buffer.from(m[2], "hex"), expected);
}

/** A server that accepts signed notices and calls `onEvent(body)` once per happening. */
export function receiver(secret, onEvent) {
	const seen = new Set(); // in production, keep the ids in your database
	return createServer((req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks);
			if (
				!verifyOcicatSignature(secret, req.headers["ocicat-signature"], raw)
			) {
				res.writeHead(401).end();
				return;
			}
			const body = JSON.parse(raw.toString("utf8"));
			if (!seen.has(body.id)) {
				seen.add(body.id);
				onEvent(body, req.headers["ocicat-event"]);
			}
			res.writeHead(204).end(); // any 2xx counts as delivered
		});
	});
}
```

### Python

This example uses only the standard library. It needs Python 3.10 or newer. With Flask, Django or FastAPI, pass it the raw bytes of the body (`request.get_data()`, `request.body`, `await request.body()`).

```python
import hashlib
import hmac
import re
import time


def verify_ocicat_signature(secret: str, header: str, raw_body: bytes, now: float | None = None) -> bool:
    """`header` is the value of ocicat-signature; `raw_body`, the untouched body."""
    m = re.fullmatch(r"t=(\d+),v1=([0-9a-f]{64})", header or "")
    if not m:
        return False
    if abs((time.time() if now is None else now) - int(m.group(1))) > 300:
        return False
    expected = hmac.new(
        secret.encode(), m.group(1).encode() + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, m.group(2))
```

## Delivery, retries and pause

- Ocicat sends in passes about 15 seconds apart. Answer with any `2xx` code in less than **5 seconds**: that is a successful delivery. Process the notice afterwards, not before answering.
- If it fails (another code, no answer or too slow), Ocicat retries up to **5 attempts** in total, waiting 1 minute, 5 minutes, 30 minutes and 2 hours between them. Every failed attempt, retries included, counts towards the pause below. After that the delivery is left as **Failed**.
- After **10 failed attempts in a row** Ocicat **pauses** the webhook and stops sending. You will see “Paused after failures”: fix your receiver and press **Resume**. Deliveries that wait more than 24 hours in the pause are discarded (left as Failed), so that old notices do not reach you all at once; the more recent ones go out when you resume.
- If the installation changes its secrets key and the secret can no longer be read, the webhook is paused with “Paused: rotate the secret”. Rotate the secret and copy the new one into your receiver.
- An administrator can also **Pause** and **Resume** by hand.

Each webhook's history (**History**) shows the last **50** deliveries with their state (Pending, Delivered, Failed or Skipped), the response code and the duration. Ocicat keeps neither the body sent nor the response, and deletes finished deliveries after 7 days.

**Test** sends a `ping` at once and tells you what your server answered, even with the webhook paused. Test and Redeliver are not retried, but a failed attempt adds to the failure count like any other (and can pause the webhook); a successful one resets it. **Redeliver** sends a delivery from the history again with the same happening `id`.

Do not rely on arrival order: two notices in a row can arrive the other way round after a retry. Use `at` to order them.

## Troubleshooting

- **“Use an https address”.** The address starts with `http://` or points at the local network and the webhook is not marked “Local network”. Ask an installation administrator to mark it, or use a public `https://` address.
- **My receiver says the signature does not match.** It is almost always the body: check that you read it raw (without your framework converting it first) and that you use the secret of **this** webhook, not another's.
- **Nothing arrives from a project.** Check that the webhook includes that project and that event, and that whoever created the webhook can see the project.
