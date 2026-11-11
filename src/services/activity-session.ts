import { normalizedDirectory } from './project-environment';

export function sessionActivityKey(instance: 'project' | 'personal', sessionId: string, directory = ''): string {
  const projectScope = instance === 'project'
    ? normalizedDirectory(directory)
    : '';
  return `${instance}:${projectScope}:${sessionId}`;
}
