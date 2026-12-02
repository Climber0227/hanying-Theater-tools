-- 每周快照表：站点自己的数据（来源=库街区同步），一直更新到该周结算为止
-- 在 Supabase 控制台 SQL Editor 执行本文件（幂等，可重复运行）
create table if not exists public.wz_player_weeks (
    uid          text        not null,               -- 游戏 UID（角色 id）
    week         integer     not null,               -- 战区周号
    difficulty   smallint    not null default 16,    -- 段位 1..16
    role_name    text,                               -- 角色名（展示用）
    total        bigint,                             -- 当周总分（快照）
    zones        jsonb       not null default '[]',  -- [{id,name,mech,monster,score,team,teamRank}]
    week_start   timestamptz,
    week_finish  timestamptz,                        -- 该周结算时间：过了就不许再更新
    locked       boolean     not null default false, -- true=已结算锁定
    sample_count integer     not null default 1,     -- 累计同步了几次
    updated_at   timestamptz not null default now(),
    primary key (uid, week)
);

create index if not exists wz_player_weeks_uid_idx on public.wz_player_weeks (uid, week desc);
create index if not exists wz_player_weeks_week_idx on public.wz_player_weeks (week desc);

alter table public.wz_player_weeks enable row level security;

drop policy if exists "wz_player_weeks read" on public.wz_player_weeks;
create policy "wz_player_weeks read" on public.wz_player_weeks for select using (true);
