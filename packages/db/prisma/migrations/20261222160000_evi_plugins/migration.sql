-- Evi plugins (2026-12-22): Notion and Linear, connected through their MCP servers.
CREATE TABLE "evi_plugins" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plugin" TEXT NOT NULL,
    "client_sealed" TEXT NOT NULL,
    "access_token_sealed" TEXT NOT NULL,
    "refresh_token_sealed" TEXT,
    "access_token_expires_at" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "tools" JSONB NOT NULL DEFAULT '[]',
    "tools_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "evi_plugins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "evi_plugins_user_plugin_key" ON "evi_plugins"("user_id", "plugin");
ALTER TABLE "evi_plugins" ADD CONSTRAINT "evi_plugins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "evi_plugin_states" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plugin" TEXT NOT NULL,
    "flow_sealed" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "evi_plugin_states_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "evi_plugin_states_expires_idx" ON "evi_plugin_states"("expires_at");
