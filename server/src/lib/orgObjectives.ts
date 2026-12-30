// ── Org objectives slice (vertical slice: coaching work) ────────────────────
// Training objectives, training plans, and wellness check-ins. Pure move from
// lib/orgData.ts — all names and signatures are unchanged. Scope guards reuse
// the roster slice (getStudent) so there is a single student-lookup path.
import { withHistoryStoreOrThrow } from './historyStore'
import { getTeam } from './teams'
import { getStudent } from './orgRoster'

export type TrainingObjective = {
  id: string
  org_auth0_id: string
  student_id: string | null
  team_id: string | null
  finding_id: string | null
  analysis_job_id: string | null
  title: string
  description: string | null
  status: 'active' | 'done' | 'archived'
  followup_analysis_job_id?: string | null
  followup_submitted_at?: string | null
  due_on: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ObjectiveInput = {
  student_id?: string | null
  team_id?: string | null
  finding_id?: string | null
  analysis_job_id?: string | null
  title: string
  description?: string | null
  due_on?: string | null
}

const OBJECTIVE_STATUSES = ['active', 'done', 'archived'] as const

export const listObjectives = async (
  auth0Id: string,
  opts: {
    studentId?: string | null
    teamId?: string | null
    status?: string | null
    scopeTeamIds?: string[] | null
  } = {},
): Promise<TrainingObjective[]> => {
  const scopeIds = (opts.scopeTeamIds ?? []).filter(
    (t): t is string => typeof t === 'string' && t.length > 0,
  )
  const scoped = opts.scopeTeamIds !== undefined && opts.scopeTeamIds !== null
  const scopeParam = scopeIds.length > 0 ? scopeIds : null
  if (scoped && scopeIds.length === 0) return []
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingObjective[]>`
    select *
    from training_objectives
    where org_auth0_id = ${auth0Id}
      and (${opts.studentId ?? null}::uuid is null or student_id = ${opts.studentId ?? null}::uuid)
      and (${opts.teamId ?? null}::uuid is null or team_id = ${opts.teamId ?? null}::uuid)
      and (${opts.status ?? null}::text is null or status = ${opts.status ?? null})
      and (
        not ${scoped}
        or team_id = any(${scopeParam}::uuid[])
        or student_id in (
          select id from students where auth0_id = ${auth0Id} and team_id = any(${scopeParam}::uuid[])
        )
      )
    order by created_at desc;
  `
    return rows ?? []
  })
}

export const createObjective = async (
  auth0Id: string,
  createdBy: string | null,
  input: ObjectiveInput,
): Promise<TrainingObjective | null> => {
  const title = input.title.trim().slice(0, 200)
  if (!title) return null
  // Scope guard: linked student/team must belong to this org.
  if (input.student_id) {
    const student = await getStudent(auth0Id, input.student_id)
    if (!student) return null
  }
  if (input.team_id) {
    const team = await getTeam(auth0Id, input.team_id)
    if (!team) return null
  }
  return withHistoryStoreOrThrow(async (db) => {
    if (input.analysis_job_id || input.finding_id) {
      const linked = await db<{ id: string }[]>`
        select a.server_job_id as id from analysis_history a
        where a.auth0_id = ${auth0Id} and a.student_id = ${input.student_id ?? null}::uuid
          and a.server_job_id = ${input.analysis_job_id ?? null}
          and a.complete = true and a.error_code is null
          and (${input.finding_id ?? null}::text is null or exists (
            select 1 from findings f where f.server_job_id = a.server_job_id and f.id = ${input.finding_id ?? null}
          ))
      `
      if (!linked.length) return null
    }
    const rows = await db<TrainingObjective[]>`
      insert into training_objectives (
        org_auth0_id, student_id, team_id, finding_id, analysis_job_id,
        title, description, due_on, created_by
      ) values (
        ${auth0Id},
        ${input.student_id ?? null}::uuid,
        ${input.team_id ?? null}::uuid,
        ${input.finding_id?.slice(0, 200) ?? null},
        ${input.analysis_job_id?.slice(0, 200) ?? null},
        ${title},
        ${input.description?.trim().slice(0, 2000) || null},
        ${input.due_on ?? null}::date,
        ${createdBy}
      )
      returning *;
    `
    return rows?.[0] ?? null
  })
}

export const setObjectiveStatus = async (
  auth0Id: string,
  id: string,
  status: string,
): Promise<TrainingObjective | null> => {
  if (!(OBJECTIVE_STATUSES as readonly string[]).includes(status)) return null
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingObjective[]>`
      update training_objectives set status = ${status}, updated_at = now()
      where org_auth0_id = ${auth0Id} and id = ${id}
      returning *;
    `
    return rows?.[0] ?? null
  })
}

/** Player may submit a newer completed analysis from the same roster identity. */
export const submitObjectiveFollowup = async (
  auth0Id: string,
  studentId: string,
  id: string,
  jobId: string,
): Promise<TrainingObjective | null> =>
  withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingObjective[]>`
    update training_objectives o
    set followup_analysis_job_id = ${jobId}, followup_submitted_at = now(), updated_at = now()
    where o.id = ${id}::uuid and o.org_auth0_id = ${auth0Id}
      and o.student_id = ${studentId}::uuid and o.status = 'active'
      and o.analysis_job_id is not null
      and o.followup_analysis_job_id is null
      and exists (
        select 1 from analysis_history a where a.server_job_id = ${jobId}
          and a.auth0_id = o.org_auth0_id and a.student_id = o.student_id
          and a.complete and a.error_code is null and a.summary_json is not null
          and a.server_job_id <> o.analysis_job_id
          and a.requested_at >= o.created_at
      )
    returning o.*;
  `
    return rows[0] ?? null
  })

export const deleteObjective = async (auth0Id: string, id: string): Promise<boolean> => {
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<{ id: string }[]>`
    delete from training_objectives
    where org_auth0_id = ${auth0Id} and id = ${id}
    returning id;
  `
    return Boolean(rows?.[0])
  })
}

// ── Training plans ───────────────────────────────────────────────────────────

export type TrainingPlan = {
  id: string
  org_auth0_id: string
  team_id: string | null
  student_id: string | null
  title: string
  description: string | null
  status: 'active' | 'done' | 'archived'
  created_by: string | null
  created_at: string
  updated_at: string
}

export const listTrainingPlans = async (
  auth0Id: string,
  opts: {
    teamId?: string | null
    studentId?: string | null
    scopeTeamIds?: string[] | null | null
  } = {},
): Promise<TrainingPlan[]> => {
  return withHistoryStoreOrThrow(async (db) => {
    const scopeIds = (opts.scopeTeamIds ?? []).filter(
      (t): t is string => typeof t === 'string' && t.length > 0,
    )
    const scoped = opts.scopeTeamIds !== undefined && opts.scopeTeamIds !== null
    const scopeParam = scopeIds.length > 0 ? scopeIds : null
    const rows = await db<TrainingPlan[]>`
    select * from training_plans
    where org_auth0_id = ${auth0Id}
      and (${opts.teamId ?? null}::uuid is null or team_id = ${opts.teamId ?? null}::uuid)
      and (${opts.studentId ?? null}::uuid is null or student_id = ${opts.studentId ?? null}::uuid)
      and (
        not ${scoped}
        or team_id = any(${scopeParam}::uuid[])
        or (team_id is null and student_id in (
          select id from students where auth0_id = ${auth0Id} and team_id = any(${scopeParam}::uuid[])
        ))
      )
    order by created_at desc;
  `
    return rows ?? []
  })
}

export const getObjective = async (
  auth0Id: string,
  id: string,
): Promise<TrainingObjective | null> => {
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingObjective[]>`
      select * from training_objectives where org_auth0_id = ${auth0Id} and id = ${id} limit 1;
    `
    return rows?.[0] ?? null
  })
}

export const getTrainingPlan = async (
  auth0Id: string,
  id: string,
): Promise<TrainingPlan | null> => {
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingPlan[]>`
      select * from training_plans where org_auth0_id = ${auth0Id} and id = ${id} limit 1;
    `
    return rows?.[0] ?? null
  })
}

export const createTrainingPlan = async (
  auth0Id: string,
  createdBy: string | null,
  input: {
    team_id?: string | null
    student_id?: string | null
    title: string
    description?: string | null
  },
): Promise<TrainingPlan | null> => {
  const title = input.title.trim().slice(0, 200)
  if (!title) return null
  if (input.student_id) {
    const student = await getStudent(auth0Id, input.student_id)
    if (!student) return null
  }
  if (input.team_id) {
    const team = await getTeam(auth0Id, input.team_id)
    if (!team) return null
  }
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingPlan[]>`
      insert into training_plans (org_auth0_id, team_id, student_id, title, description, created_by)
      values (
        ${auth0Id},
        ${input.team_id ?? null}::uuid,
        ${input.student_id ?? null}::uuid,
        ${title},
        ${input.description?.trim().slice(0, 2000) || null},
        ${createdBy}
      )
      returning *;
    `
    return rows?.[0] ?? null
  })
}

export const setTrainingPlanStatus = async (
  auth0Id: string,
  id: string,
  status: string,
): Promise<TrainingPlan | null> => {
  if (status !== 'active' && status !== 'done' && status !== 'archived') return null
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<TrainingPlan[]>`
      update training_plans set status = ${status}, updated_at = now()
      where org_auth0_id = ${auth0Id} and id = ${id}
      returning *;
    `
    return rows?.[0] ?? null
  })
}

export const deleteTrainingPlan = async (auth0Id: string, id: string): Promise<boolean> => {
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<{ id: string }[]>`
    delete from training_plans where org_auth0_id = ${auth0Id} and id = ${id} returning id;
  `
    return Boolean(rows?.[0])
  })
}

// ── Wellness check-ins (health data, §5) ─────────────────────────────────────

export type WellnessCheckin = {
  id: string
  org_auth0_id: string
  student_id: string
  sleep_hours: number | null
  fatigue: number | null
  pain: string | null
  availability: string | null
  note: string | null
  created_by: string | null
  created_at: string
}

export const listWellness = async (
  auth0Id: string,
  studentId: string,
  limit = 30,
): Promise<WellnessCheckin[]> => {
  const capped = Math.min(Math.max(limit, 1), 200)
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<WellnessCheckin[]>`
    select * from wellness_checkins
    where org_auth0_id = ${auth0Id} and student_id = ${studentId}::uuid
    order by created_at desc
    limit ${capped};
  `
    return rows ?? []
  })
}

export const createWellnessCheckin = async (
  auth0Id: string,
  createdBy: string | null,
  input: {
    student_id: string
    sleep_hours?: number | null
    fatigue?: number | null
    pain?: string | null
    availability?: string | null
    note?: string | null
  },
): Promise<WellnessCheckin | null> => {
  const student = await getStudent(auth0Id, input.student_id)
  if (!student) return null
  const sleep =
    typeof input.sleep_hours === 'number' && input.sleep_hours >= 0 && input.sleep_hours <= 24
      ? input.sleep_hours
      : null
  const fatigue =
    Number.isInteger(input.fatigue) &&
    (input.fatigue as number) >= 1 &&
    (input.fatigue as number) <= 5
      ? input.fatigue
      : null
  return withHistoryStoreOrThrow(async (db) => {
    const rows = await db<WellnessCheckin[]>`
      insert into wellness_checkins (
        org_auth0_id, student_id, sleep_hours, fatigue, pain,
        availability, note, created_by
      ) values (
        ${auth0Id},
        ${input.student_id}::uuid,
        ${sleep},
        ${fatigue},
        ${typeof input.pain === 'string' ? input.pain.trim().slice(0, 500) || null : null},
        ${typeof input.availability === 'string' ? input.availability.trim().slice(0, 60) || null : null},
        ${typeof input.note === 'string' ? input.note.trim().slice(0, 2000) || null : null},
        ${createdBy}
      )
      returning *;
    `
    return rows?.[0] ?? null
  })
}
