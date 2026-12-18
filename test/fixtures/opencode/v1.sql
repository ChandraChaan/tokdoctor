-- OpenCode 1.x SQLite (opencode-ai@1.2.0 .. 1.19.6, npm `latest` = 1.19.6) — same file, ~/.local/share/opencode/opencode.db
-- DDL copied from packages/core/src/database/schema.gen.ts @ v1.19.6 (older 1.x DBs lack some session columns)
CREATE TABLE `project` (
  `id` text PRIMARY KEY, `worktree` text NOT NULL, `vcs` text, `name` text, `icon_url` text,
  `icon_url_override` text, `icon_color` text, `time_created` integer NOT NULL, `time_updated` integer NOT NULL,
  `time_initialized` integer, `sandboxes` text NOT NULL, `commands` text
);
CREATE TABLE `session` (
  `id` text PRIMARY KEY, `project_id` text NOT NULL, `workspace_id` text, `parent_id` text, `slug` text NOT NULL,
  `directory` text NOT NULL, `path` text, `title` text NOT NULL, `version` text NOT NULL, `share_url` text,
  `summary_additions` integer, `summary_deletions` integer, `summary_files` integer, `summary_diffs` text, `metadata` text,
  `cost` real DEFAULT 0 NOT NULL, `tokens_input` integer DEFAULT 0 NOT NULL, `tokens_output` integer DEFAULT 0 NOT NULL,
  `tokens_reasoning` integer DEFAULT 0 NOT NULL, `tokens_cache_read` integer DEFAULT 0 NOT NULL,
  `tokens_cache_write` integer DEFAULT 0 NOT NULL, `revert` text, `permission` text, `agent` text, `model` text,
  `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `time_compacting` integer, `time_archived` integer,
  CONSTRAINT `fk_session_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE
);
CREATE TABLE `message` (
  `id` text PRIMARY KEY, `session_id` text NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL,
  `data` text NOT NULL,
  CONSTRAINT `fk_message_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
CREATE TABLE `part` (
  `id` text PRIMARY KEY, `message_id` text NOT NULL, `session_id` text NOT NULL, `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL, `data` text NOT NULL,
  CONSTRAINT `fk_part_message_id_message_id_fk` FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON DELETE CASCADE
);

INSERT INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES ('9f2c1e7a3b5d4c6e8f0a1b2c3d4e5f6a7b8c9d0e', '/Users/dev/projects/acme-api', 'git', 1797481800000, 1797568265210, '[]');
INSERT INTO session (id, project_id, slug, directory, title, version, cost, tokens_input, tokens_output, tokens_reasoning,
  tokens_cache_read, tokens_cache_write, agent, model, time_created, time_updated)
VALUES ('ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', '9f2c1e7a3b5d4c6e8f0a1b2c3d4e5f6a7b8c9d0e', 'quiet-harbor', '/Users/dev/projects/acme-api', 'Inspect entry file and run tests', '1.19.6', 0.0679476, 21, 237, 64, 14532, 15736,
  'build', '{"id":"claude-sonnet-4-6","providerID":"anthropic"}', 1797568200000, 1797568265210);
INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e01Hn4Lp8Qs2Tv6Wx', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568201500, 1797568201500, '{"role":"user","time":{"created":1797568201500},"agent":"build","model":{"providerID":"anthropic","modelID":"claude-sonnet-4-6"}}');
INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568201620, 1797568206050, '{"parentID":"msg_1a2f3c4d5e01Hn4Lp8Qs2Tv6Wx","role":"assistant","mode":"build","agent":"build","path":{"cwd":"/Users/dev/projects/acme-api","root":"/Users/dev/projects/acme-api"},"cost":0.056931,"tokens":{"total":14704,"input":12,"output":96,"reasoning":64,"cache":{"read":0,"write":14532}},"modelID":"claude-sonnet-4-6","providerID":"anthropic","time":{"created":1797568201620,"completed":1797568206050},"finish":"tool-calls"}');
INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a01Mn2Pq4Rs6Tu8Vw', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568260000, 1797568260000, '{"role":"user","time":{"created":1797568260000},"agent":"build","model":{"providerID":"anthropic","modelID":"claude-sonnet-4-6"}}');
INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568260110, 1797568265210, '{"parentID":"msg_1a2f3c4e8a01Mn2Pq4Rs6Tu8Vw","role":"assistant","mode":"build","agent":"build","path":{"cwd":"/Users/dev/projects/acme-api","root":"/Users/dev/projects/acme-api"},"cost":0.0110166,"tokens":{"total":15886,"input":9,"output":141,"reasoning":0,"cache":{"read":14532,"write":1204}},"modelID":"claude-sonnet-4-6","providerID":"anthropic","time":{"created":1797568260110,"completed":1797568265210},"finish":"tool-calls"}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5e01Pa1Qb2Rc3Sd4Te', 'msg_1a2f3c4d5e01Hn4Lp8Qs2Tv6Wx', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568201500, 1797568201500, '{"type":"text","text":"What does src/index.ts export?"}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5f10Ua5Vb6Wc7Xd8Ye', 'msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568201700, 1797568201700, '{"type":"step-start","snapshot":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d"}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5f11Za9Ab0Bc1Cd2De', 'msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568203410, 1797568203410, '{"type":"reasoning","text":"The user wants the exports of src/index.ts, so read it first.","time":{"start":1797568203410,"end":1797568204100}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5f12Ef3Fg4Gh5Hi6Ij', 'msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568204150, 1797568204150, '{"type":"text","text":"Let me read the entry file.","time":{"start":1797568204150,"end":1797568204390}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5f13Jk7Kl8Lm9Mn0No', 'msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568204400, 1797568204400, '{"type":"tool","callID":"toolu_01ReadXq4Lp8Ns2Vb6Hm","tool":"read","state":{"status":"completed","input":{"filePath":"/Users/dev/projects/acme-api/src/index.ts"},"output":"<path>/Users/dev/projects/acme-api/src/index.ts</path>\n<type>file</type>\n<content>\n1: import { createServer } from \"./server.js\"\n2: export { createServer }\n3: export const VERSION = \"1.4.0\"\n4: export default createServer\n\n(End of file - total 4 lines)\n</content>","title":"src/index.ts","metadata":{"preview":"import { createServer } from \"./server.js\"\nexport { createServer }\nexport const VERSION = \"1.4.0\"\nexport default createServer","truncated":false,"loaded":[]},"time":{"start":1797568205990,"end":1797568206040}}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4d5f14Op1Pq2Qr3Rs4St', 'msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568206045, 1797568206045, '{"type":"step-finish","reason":"tool-calls","snapshot":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d","cost":0.056931,"tokens":{"total":14704,"input":12,"output":96,"reasoning":64,"cache":{"read":0,"write":14532}}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4e8a01Tu5Uv6Vw7Wx8Xy', 'msg_1a2f3c4e8a01Mn2Pq4Rs6Tu8Vw', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568260000, 1797568260000, '{"type":"text","text":"Now run the tests."}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4e8a10Yz9Za0Ab1Bc2Cd', 'msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568260200, 1797568260200, '{"type":"step-start","snapshot":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d"}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4e8a11De3Ef4Fg5Gh6Hi', 'msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568261900, 1797568261900, '{"type":"text","text":"Running the test suite.","time":{"start":1797568261900,"end":1797568262100}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4e8a12Ij7Jk8Kl9Lm0Mn', 'msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568262110, 1797568262110, '{"type":"tool","callID":"toolu_01ShellKt7Wy3Pz5Rc9Jd","tool":"bash","state":{"status":"completed","input":{"command":"npm test"},"output":"> acme-api@1.4.0 test\n> node --test\n\nok 1 - createServer starts\nok 2 - VERSION is semver\n# tests 2\n# pass 2\n# fail 0","title":"npm test","metadata":{"output":"> acme-api@1.4.0 test\n> node --test\n\nok 1 - createServer starts\nok 2 - VERSION is semver\n# tests 2\n# pass 2\n# fail 0","exit":0,"truncated":false},"time":{"start":1797568262800,"end":1797568265200}}}');
INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_1a2f3c4e8a13No1Op2Pq3Qr4Rs', 'msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1797568265205, 1797568265205, '{"type":"step-finish","reason":"tool-calls","snapshot":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d","cost":0.0110166,"tokens":{"total":15886,"input":9,"output":141,"reasoning":0,"cache":{"read":14532,"write":1204}}}');
