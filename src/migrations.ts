/**
 * Each migration runs exactly once, in this order.
 * Never change existing entries, always append.
 */
export const migrations: string[] = [
  /* 1: base schema */ `
  CREATE TABLE groups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    is_staff INTEGER NOT NULL DEFAULT 0,
    is_admin INTEGER NOT NULL DEFAULT 0,
    builtin INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO groups (id, name, is_staff, is_admin, builtin) VALUES
    (1, 'Guests', 0, 0, 1), (2, 'Members', 0, 0, 1),
    (3, 'Moderators', 1, 0, 1), (4, 'Administrators', 1, 1, 1);

  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL,
    group_id INTEGER NOT NULL DEFAULT 2 REFERENCES groups(id),
    title TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'auto',
    avatar_at INTEGER,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    post_count INTEGER NOT NULL DEFAULT 0,
    read_all_id INTEGER NOT NULL DEFAULT 0,
    banned_at INTEGER,
    banned_until INTEGER,
    ban_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX users_seen ON users(last_seen_at);

  CREATE TABLE avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL, data BLOB NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES nodes(id),
    type TEXT NOT NULL CHECK (type IN ('category', 'forum')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    topic_count INTEGER NOT NULL DEFAULT 0,
    post_count INTEGER NOT NULL DEFAULT 0,
    last_topic_id INTEGER
  );
  CREATE TABLE permissions (
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    view INTEGER NOT NULL, topic INTEGER NOT NULL, reply INTEGER NOT NULL, moderate INTEGER NOT NULL,
    PRIMARY KEY (node_id, group_id)
  );

  CREATE TABLE topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    forum_id INTEGER NOT NULL REFERENCES nodes(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,
    first_post_id INTEGER,
    last_post_id INTEGER,
    last_post_at INTEGER NOT NULL,
    last_user_id INTEGER REFERENCES users(id),
    solution_id INTEGER,
    reply_count INTEGER NOT NULL DEFAULT 0,
    view_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX topics_forum ON topics(forum_id, pinned DESC, last_post_id DESC);
  CREATE INDEX topics_last ON topics(last_post_id DESC);
  CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    html TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    edited_by INTEGER REFERENCES users(id),
    deleted_at INTEGER,
    deleted_by INTEGER REFERENCES users(id)
  );
  CREATE INDEX posts_topic ON posts(topic_id, id);
  CREATE INDEX posts_user ON posts(user_id, id);
  CREATE TABLE revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX revisions_post ON revisions(post_id);
  CREATE VIRTUAL TABLE posts_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');

  CREATE TABLE reactions (
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    type TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE topic_reads (
    user_id INTEGER NOT NULL REFERENCES users(id),
    topic_id INTEGER NOT NULL REFERENCES topics(id),
    last_post_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, topic_id)
  );
  CREATE TABLE follows (
    user_id INTEGER NOT NULL REFERENCES users(id),
    topic_id INTEGER NOT NULL REFERENCES topics(id),
    PRIMARY KEY (user_id, topic_id)
  );
  CREATE INDEX follows_topic ON follows(topic_id);
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    actor_id INTEGER NOT NULL REFERENCES users(id),
    type TEXT NOT NULL,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    created_at INTEGER NOT NULL,
    read_at INTEGER
  );
  CREATE INDEX notifications_user ON notifications(user_id, read_at, id);

  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    last_message_id INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE conversation_members (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    last_read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id)
  );
  CREATE INDEX conversation_members_user ON conversation_members(user_id);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    html TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_conversation ON messages(conversation_id, id);

  CREATE TABLE reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL, created_at INTEGER NOT NULL,
    handled_at INTEGER, handled_by INTEGER REFERENCES users(id)
  );
  CREATE TABLE mod_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    forum_id INTEGER,
    action TEXT NOT NULL, target TEXT NOT NULL, link TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  /* 2: labels, polls, approval, account deletion */ `
  CREATE TABLE labels (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color INTEGER NOT NULL DEFAULT 0);
  ALTER TABLE topics ADD COLUMN label_id INTEGER REFERENCES labels(id) ON DELETE SET NULL;
  -- Pending content also counts as deleted (deleted_at) so that every existing query hides it.
  ALTER TABLE topics ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE posts ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX posts_pending ON posts(id) WHERE pending = 1;
  ALTER TABLE users ADD COLUMN deleted_at INTEGER;
  CREATE TABLE polls (
    topic_id INTEGER PRIMARY KEY REFERENCES topics(id),
    question TEXT NOT NULL, multi INTEGER NOT NULL DEFAULT 0, closes_at INTEGER
  );
  CREATE TABLE poll_options (id INTEGER PRIMARY KEY AUTOINCREMENT, topic_id INTEGER NOT NULL REFERENCES polls(topic_id), text TEXT NOT NULL);
  CREATE INDEX poll_options_topic ON poll_options(topic_id);
  CREATE TABLE poll_votes (
    option_id INTEGER NOT NULL REFERENCES poll_options(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (option_id, user_id)
  );
  `,
  /* 3: email */ `
  ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
  ALTER TABLE users ADD COLUMN mail_mentions INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_replies INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_messages INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_token TEXT;
  CREATE UNIQUE INDEX users_mail_token ON users(mail_token);
  ALTER TABLE notifications ADD COLUMN mailed_at INTEGER;
  ALTER TABLE conversation_members ADD COLUMN mailed_id INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE mail_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, unsubscribe TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL
  );
  `,
  /* 4: two-factor login, devices, decisions with reasons, blocking */ `
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_at INTEGER;
  ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN ban_id INTEGER;
  ALTER TABLE sessions ADD COLUMN device TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN used_at INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE recovery_codes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL, PRIMARY KEY (user_id, code_hash)
  );
  CREATE TABLE login_challenges (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE known_devices (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (user_id, token_hash)
  );
  CREATE TABLE blocks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, blocked_id)
  );
  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    by_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('warning', 'ban', 'post', 'topic')),
    reason TEXT NOT NULL,
    post_id INTEGER REFERENCES posts(id),
    topic_id INTEGER REFERENCES topics(id),
    points INTEGER NOT NULL DEFAULT 0,
    ends_at INTEGER,
    parent_id INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
    reported INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    objection TEXT NOT NULL DEFAULT '', objected_at INTEGER,
    answer TEXT NOT NULL DEFAULT '', answered_at INTEGER,
    withdrawn_at INTEGER
  );
  CREATE INDEX decisions_user ON decisions(user_id, id);
  CREATE TABLE warning_types (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, points INTEGER NOT NULL, days INTEGER NOT NULL);
  INSERT INTO warning_types (title, points, days) VALUES ('Off topic or repeated posts', 1, 60), ('Advertising', 2, 180), ('Insults or harassment', 3, 180);
  CREATE TABLE ban_rules (points INTEGER PRIMARY KEY, days INTEGER NOT NULL);
  INSERT INTO ban_rules VALUES (4, 3), (6, 14), (9, 0);
  `,
  /* 5: pages, consent to the rules, reports without an account, error log */ `
  ALTER TABLE users ADD COLUMN rules_at INTEGER;
  CREATE TABLE pages (slug TEXT PRIMARY KEY, body TEXT NOT NULL, html TEXT NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('contact', 'illegal')),
    user_id INTEGER REFERENCES users(id),
    name TEXT NOT NULL, email TEXT NOT NULL,
    category TEXT NOT NULL, target TEXT NOT NULL,
    post_id INTEGER REFERENCES posts(id),
    text TEXT NOT NULL, created_at INTEGER NOT NULL,
    outcome TEXT NOT NULL DEFAULT '', answer TEXT NOT NULL DEFAULT '',
    answered_at INTEGER, answered_by INTEGER REFERENCES users(id)
  );
  CREATE INDEX cases_open ON cases(id) WHERE answered_at IS NULL;
  -- What came of a report, so that the person who sent it can be told.
  ALTER TABLE reports ADD COLUMN outcome TEXT NOT NULL DEFAULT '';
  ALTER TABLE reports ADD COLUMN note TEXT NOT NULL DEFAULT '';
  ALTER TABLE reports ADD COLUMN seen_at INTEGER;
  CREATE INDEX reports_user ON reports(user_id);
  CREATE INDEX reports_open ON reports(id) WHERE handled_at IS NULL;
  -- Mail can now also go to people without an account.
  CREATE TABLE mail_queue_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, unsubscribe TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL
  );
  INSERT INTO mail_queue_new SELECT * FROM mail_queue;
  DROP TABLE mail_queue;
  ALTER TABLE mail_queue_new RENAME TO mail_queue;
  CREATE TABLE errors (
    hash TEXT PRIMARY KEY,
    place TEXT NOT NULL, message TEXT NOT NULL, stack TEXT NOT NULL,
    count INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL
  );
  `,
  /* 6: files, drafts, scheduled topics, link previews, questions per forum */ `
  -- Limits per group in megabytes. 0 = no uploads.
  ALTER TABLE groups ADD COLUMN file_mb INTEGER NOT NULL DEFAULT 8;
  ALTER TABLE groups ADD COLUMN quota_mb INTEGER NOT NULL DEFAULT 200;
  UPDATE groups SET file_mb = 0, quota_mb = 0 WHERE id = 1;
  UPDATE groups SET file_mb = 25, quota_mb = 2000 WHERE is_staff = 1;
  CREATE TABLE files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    ext TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    width INTEGER, height INTEGER,
    created_at INTEGER NOT NULL, used_at INTEGER NOT NULL
  );
  CREATE INDEX files_user ON files(user_id, id);
  CREATE TABLE file_uses (
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE
  );
  CREATE INDEX file_uses_file ON file_uses(file_id);
  CREATE INDEX file_uses_post ON file_uses(post_id);
  CREATE INDEX file_uses_message ON file_uses(message_id);
  CREATE TABLE drafts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  ) WITHOUT ROWID;
  CREATE TABLE scheduled (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    forum_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, extras TEXT NOT NULL,
    publish_at INTEGER NOT NULL, error TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE links (
    url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', site TEXT NOT NULL DEFAULT '',
    state INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL -- 0 waiting, 1 found, 2 nothing found
  );
  CREATE TABLE link_posts (url TEXT NOT NULL REFERENCES links(url) ON DELETE CASCADE, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE);
  CREATE INDEX link_posts_url ON link_posts(url);
  CREATE INDEX link_posts_post ON link_posts(post_id);
  ALTER TABLE nodes ADD COLUMN hint TEXT NOT NULL DEFAULT '';
  ALTER TABLE nodes ADD COLUMN questions TEXT NOT NULL DEFAULT ''; -- one per line, * at the end = required
  `,
  /* 7: moderation for larger forums */ `
  -- pending: 1 = waits for approval, 2 = hidden after several reports
  ALTER TABLE posts ADD COLUMN wiki INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE topics ADD COLUMN slow_minutes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE topics ADD COLUMN merged_into INTEGER REFERENCES topics(id);
  -- Level set by the team instead of the calculated one
  ALTER TABLE users ADD COLUMN trust_fixed INTEGER;
  -- Found in a spam database: posts are reviewed until a moderator approves one
  ALTER TABLE users ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('word', 'link', 'email', 'name', 'ip')),
    pattern TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('refuse', 'hold', 'block')),
    hits INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    UNIQUE (kind, pattern)
  );
  CREATE TABLE member_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    by_id INTEGER NOT NULL REFERENCES users(id),
    text TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX member_notes_user ON member_notes(user_id);
  -- item: what it is about, for example report:12
  CREATE TABLE team_tasks (item TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), taken_at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE team_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
    text TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX team_comments_item ON team_comments(item);
  CREATE TABLE announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL, html TEXT NOT NULL,
    members_only INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, ends_at INTEGER
  );
  CREATE TABLE announcements_seen (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, announcement_id)
  ) WITHOUT ROWID;
  `,
  /* 8: community */ `
  -- Groups: more than one per member, on request or by rules
  ALTER TABLE groups ADD COLUMN description TEXT NOT NULL DEFAULT '';
  ALTER TABLE groups ADD COLUMN joining TEXT NOT NULL DEFAULT 'closed'; -- closed, request, open or auto
  ALTER TABLE groups ADD COLUMN need_posts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE groups ADD COLUMN need_days INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE groups ADD COLUMN need_reactions INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE user_groups (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    auto INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, group_id)
  ) WITHOUT ROWID;
  CREATE INDEX user_groups_group ON user_groups(group_id);
  CREATE TABLE group_requests (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    text TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, group_id)
  ) WITHOUT ROWID;
  -- Groups without stored rights used to see every forum. They now start with the rights of ordinary members.
  INSERT OR IGNORE INTO permissions SELECT p.node_id, g.id, p.view, p.topic, p.reply, p.moderate FROM permissions p, groups g WHERE p.group_id = 2 AND g.builtin = 0 AND g.is_staff = 0;

  CREATE TABLE invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  ALTER TABLE users ADD COLUMN invited_by INTEGER REFERENCES users(id);

  -- Members
  ALTER TABLE users ADD COLUMN welcomed INTEGER NOT NULL DEFAULT 0;
  UPDATE users SET welcomed = 1;
  ALTER TABLE users ADD COLUMN font_size TEXT NOT NULL DEFAULT 'm';
  ALTER TABLE users ADD COLUMN cover_at INTEGER;
  ALTER TABLE users ADD COLUMN mail_topics INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_weekly INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN weekly_at INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE covers (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, mime TEXT NOT NULL, data BLOB NOT NULL);
  CREATE TABLE profile_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL, hint TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('text', 'long', 'link', 'choice')),
    choices TEXT NOT NULL DEFAULT '',
    audience TEXT NOT NULL CHECK (audience IN ('all', 'members', 'staff')),
    in_posts INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE profile_values (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    field_id INTEGER NOT NULL REFERENCES profile_fields(id) ON DELETE CASCADE,
    value TEXT NOT NULL, PRIMARY KEY (user_id, field_id)
  ) WITHOUT ROWID;
  CREATE TABLE badges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL,
    rule TEXT NOT NULL DEFAULT '' CHECK (rule IN ('', 'posts', 'topics', 'reactions', 'solutions', 'days')),
    amount INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO badges (title, description, icon, rule, amount) VALUES
    ('First words', 'Wrote a first post', '🌱', 'posts', 1), ('Conversation starter', 'Started 10 topics', '💬', 'topics', 10),
    ('Problem solver', 'Wrote a reply that solved a topic', '🔧', 'solutions', 1), ('Expert', 'Solved 25 topics', '🎓', 'solutions', 25),
    ('Appreciated', 'Received 50 reactions', '⭐', 'reactions', 50), ('One year', 'A member for a year', '🎂', 'days', 365);
  CREATE TABLE user_badges (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    badge_id INTEGER NOT NULL REFERENCES badges(id) ON DELETE CASCADE,
    reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, badge_id)
  ) WITHOUT ROWID;
  -- Shown under the name of members who have no title of their own
  CREATE TABLE ranks (posts INTEGER PRIMARY KEY, title TEXT NOT NULL);

  -- What reaches a member. level: 1 = follow, -1 = mute
  CREATE TABLE watches (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('forum', 'label', 'member')), ref INTEGER NOT NULL,
    level INTEGER NOT NULL, PRIMARY KEY (user_id, kind, ref)
  ) WITHOUT ROWID;
  CREATE INDEX watches_ref ON watches(kind, ref);
  CREATE TABLE bookmarks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '', remind_at INTEGER, created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id)
  ) WITHOUT ROWID;
  CREATE INDEX bookmarks_due ON bookmarks(remind_at) WHERE remind_at IS NOT NULL;
  -- News that aren't about somebody's post: badges, reminders, groups
  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL, link TEXT NOT NULL,
    created_at INTEGER NOT NULL, read_at INTEGER, mailed_at INTEGER
  );
  CREATE INDEX alerts_user ON alerts(user_id, read_at);
  CREATE TABLE push_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE, device TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  ALTER TABLE topic_reads ADD COLUMN position_id INTEGER NOT NULL DEFAULT 0;

  -- Several labels per topic, voting for ideas
  CREATE TABLE topic_labels (
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (topic_id, label_id)
  ) WITHOUT ROWID;
  CREATE INDEX topic_labels_label ON topic_labels(label_id);
  INSERT INTO topic_labels SELECT id, label_id FROM topics WHERE label_id IN (SELECT id FROM labels);
  ALTER TABLE topics DROP COLUMN label_id;
  ALTER TABLE nodes ADD COLUMN voting INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE topics ADD COLUMN vote_count INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE topic_votes (
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, PRIMARY KEY (topic_id, user_id)
  ) WITHOUT ROWID;
  `,
  /* 9: API keys, webhooks, passkeys, logins with other accounts and for other sites, imports */ `
  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL,
    created_at INTEGER NOT NULL, used_at INTEGER, expires_at INTEGER
  );
  CREATE INDEX api_keys_user ON api_keys(user_id);

  CREATE TABLE webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, events TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'json', reach TEXT NOT NULL DEFAULT 'public',
    active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
  );
  CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
    next_at INTEGER, tries INTEGER NOT NULL DEFAULT 0, status INTEGER, error TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX deliveries_due ON deliveries(next_at) WHERE next_at IS NOT NULL;
  CREATE INDEX deliveries_hook ON deliveries(webhook_id, id);

  CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);

  -- Members who signed up through another service have no password until they choose one
  ALTER TABLE users ADD COLUMN no_password INTEGER NOT NULL DEFAULT 0;
  -- Other services members can log in with
  CREATE TABLE login_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, issuer TEXT NOT NULL, client_id TEXT NOT NULL, client_secret TEXT NOT NULL,
    signup INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE identities (
    service_id INTEGER NOT NULL REFERENCES login_services(id) ON DELETE CASCADE,
    subject TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, PRIMARY KEY (service_id, subject)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX identities_user ON identities(user_id, service_id);

  -- Other sites whose visitors can log in with an account of this forum
  CREATE TABLE clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, secret_hash TEXT, redirects TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE client_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect TEXT NOT NULL, scope TEXT NOT NULL, nonce TEXT NOT NULL, challenge TEXT NOT NULL, auth_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE client_tokens (
    token_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE client_grants (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, client_id)
  ) WITHOUT ROWID;

  -- Addresses of an imported forum
  CREATE TABLE old_ids (
    source TEXT NOT NULL, kind TEXT NOT NULL, old_id TEXT NOT NULL, new_id INTEGER NOT NULL,
    PRIMARY KEY (source, kind, old_id)
  ) WITHOUT ROWID;
  `,
  /* 10: languages, look */
  `
  ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT '';
  -- Logo, icon and font file
  CREATE TABLE assets (name TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
  `,
  /* 11: themes */
  `
  -- Uploaded themes, and the one a member chose
  CREATE TABLE themes (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID;
  ALTER TABLE users ADD COLUMN skin TEXT NOT NULL DEFAULT '';
  -- An emoji in front of a forum
  ALTER TABLE nodes ADD COLUMN icon TEXT NOT NULL DEFAULT '';
  -- Green was stored as the standard before there were themes, which bring their own
  DELETE FROM settings WHERE key = 'accent' AND value = 'green';
  `,
  /* 12: speed, colours of groups */
  `
  UPDATE badges SET icon = CASE icon WHEN '🌱' THEN 'plant' WHEN '💬' THEN 'chat' WHEN '🔧' THEN 'wrench' WHEN '🎓' THEN 'study' WHEN '⭐' THEN 'starred' WHEN '🎂' THEN 'calendar' WHEN '🏅' THEN 'medal' ELSE icon END;
  CREATE INDEX topics_pending ON topics(id) WHERE pending = 1;
  CREATE INDEX topics_alone ON topics(created_at) WHERE reply_count = 0 AND locked = 0;
  CREATE INDEX topics_unread ON topics(forum_id, last_post_id DESC);
  -- These hold all that lists, counts and searches ask for, so the large rows with the texts are only read when shown
  CREATE INDEX posts_light ON posts(id, topic_id, user_id, created_at, deleted_at);
  DROP INDEX posts_topic;
  CREATE INDEX posts_topic ON posts(topic_id, id, deleted_at);
  ALTER TABLE groups ADD COLUMN color INTEGER NOT NULL DEFAULT 0; -- 0 = none, see .gc-1 and so on in style.css
  `,
  /* 13: statistics */
  `
  -- Only totals: nothing here says who it was
  CREATE TABLE stats_days (day TEXT PRIMARY KEY, active INTEGER NOT NULL, views INTEGER NOT NULL, guest_views INTEGER NOT NULL) WITHOUT ROWID;
  CREATE INDEX posts_created ON posts(created_at) WHERE deleted_at IS NULL;
  CREATE INDEX reactions_created ON reactions(created_at);
  `,
  /* 14: articles, blogs, databases, own pages */
  `
  ALTER TABLE nodes ADD COLUMN kind TEXT NOT NULL DEFAULT ''; -- '' = forum, articles, blogs, data
  ALTER TABLE nodes ADD COLUMN display TEXT NOT NULL DEFAULT ''; -- of a database: '' = table, cards
  ALTER TABLE nodes ADD COLUMN menu INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE topics ADD COLUMN summary TEXT NOT NULL DEFAULT '';
  ALTER TABLE topics ADD COLUMN comments_off INTEGER NOT NULL DEFAULT 0; -- by the author of a blog entry
  CREATE TABLE data_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    title TEXT NOT NULL, type TEXT NOT NULL, options TEXT NOT NULL DEFAULT '',
    must INTEGER NOT NULL DEFAULT 0, listed INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX data_fields_node ON data_fields(node_id);
  CREATE TABLE data_values (
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    field_id INTEGER NOT NULL REFERENCES data_fields(id) ON DELETE CASCADE,
    value TEXT NOT NULL, number REAL, -- numbers and dates once more, to sort by
    PRIMARY KEY (topic_id, field_id)
  ) WITHOUT ROWID;
  CREATE INDEX data_values_field ON data_values(field_id, value);
  -- Pages put together from blocks
  CREATE TABLE own_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    blocks TEXT NOT NULL DEFAULT '[]', -- JSON, see own-pages.ts
    groups TEXT NOT NULL DEFAULT '', -- numbers with commas, empty = everyone
    live INTEGER NOT NULL DEFAULT 0, menu INTEGER NOT NULL DEFAULT 0, icon TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  ALTER TABLE file_uses ADD COLUMN page_id INTEGER REFERENCES own_pages(id) ON DELETE CASCADE;
  CREATE INDEX file_uses_page ON file_uses(page_id) WHERE page_id IS NOT NULL;
  `,
  /* 15: names, choices for every kind of notification, privacy, filters for topics */
  `
  -- Names members had before. Nobody else can take them while the account exists
  CREATE TABLE old_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, name_key TEXT NOT NULL,
    by_id INTEGER, -- the administrator who changed it, empty = the member
    changed_at INTEGER NOT NULL
  );
  CREATE INDEX old_names_key ON old_names(name_key);
  CREATE INDEX old_names_user ON old_names(user_id);
  -- What to hear about, see notices.ts. One choice covered several kinds before, and everything was shown and pushed
  ALTER TABLE users ADD COLUMN mail_solutions INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_reminders INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_groups INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN mail_reactions INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN mail_badges INTEGER NOT NULL DEFAULT 0;
  UPDATE users SET mail_solutions = mail_mentions, mail_reminders = mail_mentions, mail_groups = mail_mentions;
  ALTER TABLE users ADD COLUMN here_off TEXT NOT NULL DEFAULT ''; -- kinds with spaces between them
  ALTER TABLE users ADD COLUMN push_off TEXT NOT NULL DEFAULT 'decision';
  -- Only there for an email or a message from the browser, not shown on the site
  ALTER TABLE notifications ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alerts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alerts ADD COLUMN kind TEXT NOT NULL DEFAULT 'group';
  -- all, members, follow (whom the member follows) or nobody
  ALTER TABLE users ADD COLUMN see_profile TEXT NOT NULL DEFAULT 'all';
  ALTER TABLE users ADD COLUMN see_online TEXT NOT NULL DEFAULT 'all';
  ALTER TABLE users ADD COLUMN may_write TEXT NOT NULL DEFAULT 'members';
  -- Holds all that counting, filtering and sorting the topics of a forum asks for
  CREATE INDEX topics_facts ON topics(forum_id, last_post_id DESC, deleted_at, merged_into, pinned, last_post_at, user_id, reply_count, vote_count, solution_id);
  `,
  /* 16: limited administrators, finer rights */
  `
  ALTER TABLE groups ADD COLUMN areas TEXT NOT NULL DEFAULT ''; -- of the administration, with commas, see admin-menu.ts
  ALTER TABLE sessions ADD COLUMN admin_at INTEGER; -- when the password was last asked for, renewed by activity in the administration
  -- Only what differs from the standard, see Fine in access.ts. Without a forum it counts everywhere
  CREATE TABLE fine_rights (
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    node_id INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
    name TEXT NOT NULL, value INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX fine_rights_place ON fine_rights(group_id, COALESCE(node_id, 0), name);
  CREATE INDEX fine_rights_node ON fine_rights(node_id) WHERE node_id IS NOT NULL;
  `,
  /* 17: private topics, votes for answers, stops in one topic, messages to many, topics from feeds */
  `
  ALTER TABLE nodes ADD COLUMN private_topics INTEGER NOT NULL DEFAULT 0; -- members see only their own, see access.ts
  CREATE INDEX topics_own ON topics(forum_id, user_id);
  -- Questions and answers: the best answer first
  ALTER TABLE nodes ADD COLUMN answers INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE posts ADD COLUMN vote_count INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE post_votes (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id)
  ) WITHOUT ROWID;
  CREATE INDEX post_votes_user ON post_votes(user_id);
  -- Prepared texts for warnings
  ALTER TABLE warning_types ADD COLUMN text TEXT NOT NULL DEFAULT '';
  -- Decisions can now be about replies in one topic, too. The old table only allowed four kinds
  CREATE TABLE decisions_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    by_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL, -- warning, ban, post, topic, reply
    reason TEXT NOT NULL,
    post_id INTEGER REFERENCES posts(id),
    topic_id INTEGER REFERENCES topics(id),
    points INTEGER NOT NULL DEFAULT 0,
    ends_at INTEGER,
    parent_id INTEGER REFERENCES decisions_new(id) ON DELETE SET NULL,
    reported INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    objection TEXT NOT NULL DEFAULT '', objected_at INTEGER,
    answer TEXT NOT NULL DEFAULT '', answered_at INTEGER,
    withdrawn_at INTEGER
  );
  INSERT INTO decisions_new SELECT * FROM decisions ORDER BY id;
  DROP TABLE decisions;
  ALTER TABLE decisions_new RENAME TO decisions;
  CREATE INDEX decisions_user ON decisions(user_id, id);
  -- Members who can't reply in one topic
  CREATE TABLE topic_stops (
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    by_id INTEGER NOT NULL REFERENCES users(id),
    decision_id INTEGER, reason TEXT NOT NULL, ends_at INTEGER, created_at INTEGER NOT NULL,
    PRIMARY KEY (topic_id, user_id)
  ) WITHOUT ROWID;
  CREATE INDEX topic_stops_user ON topic_stops(user_id);
  -- News by email: only with consent, and since when
  ALTER TABLE users ADD COLUMN news_at INTEGER;
  CREATE TABLE mailings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    by_id INTEGER NOT NULL REFERENCES users(id),
    way TEXT NOT NULL, kind TEXT NOT NULL, -- message or email, news or notice
    title TEXT NOT NULL, body TEXT NOT NULL,
    filter TEXT NOT NULL DEFAULT '{}', -- JSON, see mailings.ts
    state TEXT NOT NULL DEFAULT 'draft', -- draft, sending, stopped, done
    created_at INTEGER NOT NULL, started_at INTEGER, done_at INTEGER
  );
  CREATE TABLE mailing_people (
    mailing_id INTEGER NOT NULL REFERENCES mailings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state INTEGER NOT NULL DEFAULT 0, -- 0 = waits, 1 = sent, 2 = left out
    sent_at INTEGER,
    PRIMARY KEY (mailing_id, user_id)
  ) WITHOUT ROWID;
  CREATE INDEX mailing_people_waiting ON mailing_people(mailing_id, user_id) WHERE state = 0;
  ALTER TABLE conversations ADD COLUMN mailing_id INTEGER; -- not listed for the sender until somebody answers
  -- Topics from RSS and Atom feeds
  CREATE TABLE feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL, forum_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id),
    prefix TEXT NOT NULL DEFAULT '', whole INTEGER NOT NULL DEFAULT 0, first INTEGER NOT NULL DEFAULT 3, minutes INTEGER NOT NULL DEFAULT 60, active INTEGER NOT NULL DEFAULT 1,
    etag TEXT NOT NULL DEFAULT '', modified TEXT NOT NULL DEFAULT '',
    next_at INTEGER NOT NULL DEFAULT 0, read_at INTEGER, error TEXT NOT NULL DEFAULT '', fails INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE feed_entries (
    feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
    hash TEXT NOT NULL, topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL, seen_at INTEGER NOT NULL,
    PRIMARY KEY (feed_id, hash)
  ) WITHOUT ROWID;
  CREATE INDEX feed_entries_topic ON feed_entries(topic_id) WHERE topic_id IS NOT NULL;
  -- Copies of pictures from other sites. The files are in the folder for pictures.
  CREATE TABLE outside_pictures (
    hash TEXT PRIMARY KEY, ext TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, -- no ext = couldn't be fetched
    fetched_at INTEGER NOT NULL, used_at INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE INDEX outside_pictures_used ON outside_pictures(used_at);
  `,
  /* 18: gallery and downloads */
  `
  -- Pictures of albums and files of versions. Those within a text are only in file_uses
  CREATE TABLE attachments (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', downloads INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (post_id, file_id)
  ) WITHOUT ROWID;
  CREATE INDEX attachments_file ON attachments(file_id);
  -- The post says what is new in the version. The link is for files that lie elsewhere
  CREATE TABLE versions (
    post_id INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    name TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', clicks INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE ratings (post_id INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5));
  ALTER TABLE files ADD COLUMN big_id INTEGER REFERENCES files(id) ON DELETE CASCADE; -- a small copy of this picture, for lists
  CREATE INDEX files_big ON files(big_id) WHERE big_id IS NOT NULL;
  ALTER TABLE nodes ADD COLUMN support_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL; -- where downloads get their support topic
  ALTER TABLE topics ADD COLUMN support_topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL;
  CREATE INDEX topics_support ON topics(support_topic_id) WHERE support_topic_id IS NOT NULL;
  CREATE INDEX nodes_support ON nodes(support_id) WHERE support_id IS NOT NULL;
  `,
];
