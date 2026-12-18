-- OpenCode 2.6.3 (current) — ~/.local/share/opencode/opencode.db (subset of tables)
-- DDL copied from packages/core/src/database/schema.gen.ts @ v2.6.3
CREATE TABLE `project` (
  `id` text PRIMARY KEY,
  `worktree` text NOT NULL,
  `vcs` text,
  `name` text,
  `icon_url` text,
  `icon_url_override` text,
  `icon_color` text,
  `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL,
  `time_initialized` integer,
  `time_active` integer DEFAULT 0 NOT NULL,
  `time_archived` integer,
  `sandboxes` text NOT NULL,
  `commands` text
);
CREATE TABLE `session_v2` (
  `id` text PRIMARY KEY,
  `project_id` text NOT NULL,
  `workspace_id` text,
  `parent_id` text,
  `fork_session_id` text,
  `fork_boundary` text,
  `slug` text NOT NULL,
  `directory` text NOT NULL,
  `path` text,
  `title` text,
  `version` text NOT NULL,
  `share_url` text,
  `summary_additions` integer,
  `summary_deletions` integer,
  `summary_files` integer,
  `summary_diffs` text,
  `metadata` text,
  `cost` real DEFAULT 0 NOT NULL,
  `tokens_input` integer DEFAULT 0 NOT NULL,
  `tokens_output` integer DEFAULT 0 NOT NULL,
  `tokens_reasoning` integer DEFAULT 0 NOT NULL,
  `tokens_cache_read` integer DEFAULT 0 NOT NULL,
  `tokens_cache_write` integer DEFAULT 0 NOT NULL,
  `revert` text,
  `permission` text,
  `agent` text,
  `model` text,
  `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL,
  `time_busy` integer,
  `time_idle` integer,
  `time_viewed` integer,
  `idle_outcome` text,
  `time_compacting` integer,
  `time_archived` integer,
  `time_suspended` integer,
  `resume_attempts` integer DEFAULT 0 NOT NULL,
  CONSTRAINT `fk_session_v2_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE
);
CREATE TABLE `session_message` (
  `id` text PRIMARY KEY,
  `session_id` text NOT NULL,
  `type` text NOT NULL,
  `seq` integer NOT NULL,
  `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL,
  `data` text NOT NULL,
  CONSTRAINT `fk_session_message_session_id_session_v2_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session_v2`(`id`) ON DELETE CASCADE
);
CREATE TABLE `session_part` (
  `message_id` text NOT NULL,
  `session_id` text NOT NULL,
  `ordinal` integer NOT NULL,
  `type` text NOT NULL,
  `call_id` text,
  `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL,
  `data` text NOT NULL,
  CONSTRAINT `session_part_pk` PRIMARY KEY(`message_id`, `ordinal`),
  CONSTRAINT `fk_session_part_message_id_session_message_id_fk` FOREIGN KEY (`message_id`) REFERENCES `session_message`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_session_part_session_id_session_v2_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session_v2`(`id`) ON DELETE CASCADE
);
CREATE UNIQUE INDEX `session_message_session_seq_idx` ON `session_message` (`session_id`,`seq`);
CREATE INDEX `session_message_session_type_seq_idx` ON `session_message` (`session_id`,`type`,`seq`);
CREATE INDEX `session_message_session_time_created_id_idx` ON `session_message` (`session_id`,`time_created`,`id`);
CREATE INDEX `session_message_time_created_idx` ON `session_message` (`time_created`);
CREATE INDEX `session_part_session_message_idx` ON `session_part` (`session_id`,`message_id`,`ordinal`);
CREATE INDEX `session_v2_project_idx` ON `session_v2` (`project_id`);
CREATE INDEX `session_v2_parent_time_updated_idx` ON `session_v2` (`parent_id`,`time_updated`);

INSERT INTO project (id, worktree, vcs, time_created, time_updated, time_active, sandboxes) VALUES ('9f2c1e7a3b5d4c6e8f0a1b2c3d4e5f6a7b8c9d0e', '/Users/dev/projects/acme-api', 'git', 1797481800000, 1797568265210, 1797568260000, '[]');
INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, path, title, version, cost,
  tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, agent, model,
  time_created, time_updated, time_busy, time_idle, idle_outcome, resume_attempts)
VALUES ('ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', '9f2c1e7a3b5d4c6e8f0a1b2c3d4e5f6a7b8c9d0e', NULL, 'quiet-harbor', '/Users/dev/projects/acme-api', NULL, 'Inspect entry file and run tests', '2.6.3', 0.0679476,
  21, 237, 64, 14532, 15736, 'build', '{"id":"claude-sonnet-4-6","providerID":"anthropic","variant":"default"}',
  1797568200000, 1797568265210, 1797568260050, 1797568265300, 'succeeded', 0);
INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e01Hn4Lp8Qs2Tv6Wx', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 'user', 2, 1797568201500, 1797568201500, '{"time":{"created":1797568201500},"text":"What does src/index.ts export?"}');
INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 'assistant', 4, 1797568201620, 1797568206050, '{"time":{"created":1797568201620,"firstToken":1797568203410,"streamed":1797568205980,"completed":1797568206050},"agent":"build","model":{"id":"claude-sonnet-4-6","providerID":"anthropic","variant":"default"},"content":[],"snapshot":{"start":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d","end":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d"},"finish":"tool-calls","rawFinish":"tool_use","cost":0.056931,"tokens":{"input":12,"output":96,"reasoning":64,"cache":{"read":0,"write":14532}}}');
INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a01Mn2Pq4Rs6Tu8Vw', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 'user', 14, 1797568260000, 1797568260000, '{"time":{"created":1797568260000},"text":"Now run the tests."}');
INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 'assistant', 16, 1797568260110, 1797568265210, '{"time":{"created":1797568260110,"firstToken":1797568261900,"streamed":1797568262790,"completed":1797568265210},"agent":"build","model":{"id":"claude-sonnet-4-6","providerID":"anthropic","variant":"default"},"content":[],"snapshot":{"start":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d","end":"5b1d0e9c7a2f4e6b8d3c1a0f9e8d7c6b5a4f3e2d"},"finish":"tool-calls","rawFinish":"tool_use","cost":0.0110166,"tokens":{"input":9,"output":141,"reasoning":0,"cache":{"read":14532,"write":1204}}}');
INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 0, 'reasoning', NULL, 1797568203410, 1797568204100, '{"type":"reasoning","text":"The user wants the exports of src/index.ts, so read it first.","time":{"created":1797568203410,"completed":1797568204100}}');
INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1, 'text', NULL, 1797568204150, 1797568204390, '{"type":"text","text":"Let me read the entry file."}');
INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4d5e02Ab3Cd5Ef7Gh9Jk', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 2, 'tool', 'toolu_01ReadXq4Lp8Ns2Vb6Hm', 1797568204400, 1797568206040, '{"type":"tool","id":"toolu_01ReadXq4Lp8Ns2Vb6Hm","name":"read","executed":false,"state":{"status":"completed","input":{"path":"src/index.ts"},"content":[{"type":"text","text":"Read file src/index.ts, lines 1-4\n1: import { createServer } from \"./server.js\"\n2: export { createServer }\n3: export const VERSION = \"1.4.0\"\n4: export default createServer"}],"metadata":{"truncated":false}},"time":{"created":1797568204400,"ran":1797568205990,"completed":1797568206040}}');
INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 0, 'text', NULL, 1797568261900, 1797568262100, '{"type":"text","text":"Running the test suite."}');
INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES ('msg_1a2f3c4e8a02Xy3Za5Bc7De9Fg', 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP', 1, 'tool', 'toolu_01ShellKt7Wy3Pz5Rc9Jd', 1797568262110, 1797568265200, '{"type":"tool","id":"toolu_01ShellKt7Wy3Pz5Rc9Jd","name":"shell","executed":false,"state":{"status":"completed","input":{"command":"npm test"},"content":[{"type":"text","text":"> acme-api@1.4.0 test\n> node --test\n\nok 1 - createServer starts\nok 2 - VERSION is semver\n# tests 2\n# pass 2\n# fail 0"}],"metadata":{"status":"completed","truncated":false,"exit":0}},"time":{"created":1797568262110,"ran":1797568262800,"completed":1797568265200}}');
