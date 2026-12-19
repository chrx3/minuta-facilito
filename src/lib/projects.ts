import { client, type Project } from './client'

export function mostRecentProjectId(projects: Pick<Project, 'id' | 'updatedAt'>[]) {
  return [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null
}

/** The most recently updated project, creating a "General" one when there is none yet. */
export async function getDefaultProjectId(): Promise<string> {
  const projects: Project[] = []
  let nextToken: string | null | undefined
  do {
    const page = await client.models.Project.list({ nextToken })
    projects.push(...page.data)
    nextToken = page.nextToken
  } while (nextToken)

  const existing = mostRecentProjectId(projects)
  if (existing) return existing

  const { data, errors } = await client.models.Project.create({ name: 'General' })
  if (!data) throw new Error(errors?.[0]?.message ?? 'No se pudo crear el proyecto por defecto')
  return data.id
}
