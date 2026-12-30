# TechCom

[![Tests](https://github.com/luqieysf/techcom-chat/actions/workflows/test.yml/badge.svg)](https://github.com/luqieysf/techcom-chat/actions/workflows/test.yml)

A real-time team chat that keeps working when one of its servers goes down. Several servers share one chat through Redis, and people are moved to another server without losing a message.

It started as my project for Parallel and Distributed Computing in my Computer Science diploma, and this is a new version built around the same idea.

![A channel with a poll and a picture. The map in the corner shows that server-1 is down and the chat moved to server-2.](docs/chat.png)

## What it does

- Public channels, private channels and direct chats
- Replies, reactions, mentions, polls, pictures, pinned messages, editing and deleting
- Who is online, who is typing, unread counts, and "Seen" in direct chats
- Search with Ctrl+K, notifications, light and dark themes, and a phone layout
- A small live map of the servers, so you can watch the chat move when one goes down

## Run it

**With Docker**, to get two servers, Redis and a load balancer:

```
docker compose up --build
```

Open http://localhost:8080. To see it move to the other server, run `docker compose kill server-1` while you chat. Bring it back with `docker compose start server-1`.

**Without Docker**, you need [Node.js](https://nodejs.org) 22 or newer. This starts one server that keeps messages in memory:

```
npm install
npm start
```

Open http://localhost:3000.

## How it works

```mermaid
flowchart LR
  A[Browser] --> N[nginx]
  B[Browser] --> N
  N --> S1[server-1]
  N --> S2[server-2]
  S1 <--> R[(Redis)]
  S2 <--> R
```

- **One chat, many servers.** A server saves each change in Redis, then publishes it. Every server hears it and passes it on to its own connections.
- **No lost or repeated messages.** The browser gives each message an id and keeps it until a server confirms it. If the connection drops first, it sends the message again, and the server recognises the id and saves it only once.
- **Noticing a crash.** Each server says "still here" every two seconds. After seven seconds of silence, the others count it and its people as gone.
- **Catching up.** After reconnecting, the browser loads what it missed.
- **Changes at the same moment.** Reactions, votes and pins are stored apart from the message, so two servers cannot overwrite each other.

| File | Job |
| --- | --- |
| `src/chat.js` | Channels and messages, and who may see them |
| `src/accounts.js` | Users, passwords and sessions |
| `src/live.js` | Live connections, and which people and servers are up |
| `src/stores/` | Two stores with the same methods: Redis and memory |
| `src/app.js` | Web server: signing in, pictures and page files |
| `public/js/` | The page, in plain JavaScript |

## Safety

Passwords are hashed with scrypt, and only a hash of each session is stored. Messages are always shown as text, so they cannot run code. Every request checks that you are in the channel, and pictures are checked by their content. Signing in, sending and uploading are rate limited.

## Tests

`npm test` runs everything in memory. Set `REDIS_URL` to run the same tests against Redis, but use an empty one, because the tests clear it. GitHub runs both on every push, then starts the Docker setup and kills a server to check that the chat still answers.

## Known limits

- Redis itself is a single point of failure. A real deployment would add a replica.
- Pictures are kept in Redis, up to 3 MB each, which suits a small team.
- Each channel keeps its newest 5,000 messages, and search looks through the newest 1,000 of each.
- There is no password reset, because the app does not ask for an email address.
- The Docker setup is for your own computer. Put it behind HTTPS and set `SECURE_COOKIE=1` before using it on the internet.
