-- 分布式运行状态、节点自动调度/故障切换、实体服务器软件资源监控与后时分载压力控制
CREATE TABLE IF NOT EXISTS cluster_nodes (
  id                   TEXT    PRIMARY KEY,
  name                 TEXT    NOT NULL,
  node_type            TEXT    NOT NULL
                       CHECK (node_type IN ('cf_worker', 'cf_tunnel', 'd1_db', 'oracle_linux', 'linux_host', 'other')),
  role                 TEXT    NOT NULL DEFAULT 'standby'
                       CHECK (role IN ('primary', 'standby', 'edge', 'database', 'tunnel')),
  endpoint_url         TEXT,
  region               TEXT,
  cpu_cores            REAL,
  memory_mb            INTEGER,
  cpu_load             REAL,
  mem_used_pct         REAL,
  proc_cpu_pct         REAL,
  proc_mem_mb          INTEGER,
  req_per_min          INTEGER NOT NULL DEFAULT 0,
  active_conns         INTEGER NOT NULL DEFAULT 0,
  pressure_level       TEXT    NOT NULL DEFAULT 'normal'
                       CHECK (pressure_level IN ('normal', 'elevated', 'high', 'shedding')),
  max_cpu_pct          INTEGER NOT NULL DEFAULT 80,
  max_mem_mb           INTEGER NOT NULL DEFAULT 512,
  max_pressure_rpm     INTEGER NOT NULL DEFAULT 600,
  defer_mode           TEXT    NOT NULL DEFAULT 'auto'
                       CHECK (defer_mode IN ('auto', 'always', 'off')),
  deferred_count       INTEGER NOT NULL DEFAULT 0,
  latency_ms           INTEGER,
  expires_at           INTEGER,
  weight               INTEGER NOT NULL DEFAULT 100,
  auto_weight          INTEGER NOT NULL DEFAULT 1,
  status               TEXT    NOT NULL DEFAULT 'online'
                       CHECK (status IN ('online', 'degraded', 'offline', 'draining', 'expired')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at    INTEGER,
  last_error           TEXT,
  node_token_hash      TEXT,
  enabled              INTEGER NOT NULL DEFAULT 1,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cluster_nodes_status ON cluster_nodes(enabled, status, weight DESC);
CREATE INDEX IF NOT EXISTS idx_cluster_nodes_token ON cluster_nodes(node_token_hash) WHERE node_token_hash IS NOT NULL;
