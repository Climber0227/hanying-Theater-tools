-- 战区榜单镜像库
-- 把源站每周 16 个段位的榜单（每段位 top100）落库一次，
-- 「我的」页核对历史排行榜 / 同阵容名次全部读我们自己的库，不再反复请求 api.huaxu.app。
-- 在 Supabase 控制台 → SQL Editor 执行一次即可。

create table if not exists wz_rank_rows (
  week int not null,
  difficulty smallint not null,
  player_id text not null,
  player_name text,
  total bigint,
  rank_no int,
  zones jsonb not null default '[]'::jsonb,  -- [{id,name,mech,monster,score,rank:{rank,total},chars:[{id,characterName,frameName,rank}]}]
  updated_at timestamptz default now(),
  primary key (week, difficulty, player_id)
);

create index if not exists wz_rank_rows_player_idx on wz_rank_rows (player_id, week);
create index if not exists wz_rank_rows_week_idx on wz_rank_rows (week);

alter table wz_rank_rows enable row level security;
drop policy if exists "public read" on wz_rank_rows;
create policy "public read" on wz_rank_rows for select using (true);

-- 已入库的周（用于「该周未上榜」判定与增量续传：知道哪些周、哪些段位已经拉过）
create table if not exists wz_rank_weeks (
  week int primary key,
  difficulties smallint[] not null default '{}',
  start timestamptz,
  finish timestamptz,
  rows int default 0,
  updated_at timestamptz default now()
);

alter table wz_rank_weeks enable row level security;
drop policy if exists "public read" on wz_rank_weeks;
create policy "public read" on wz_rank_weeks for select using (true);
