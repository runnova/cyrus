export const PERM_ORDER = ['read', 'write', 'social', 'realtime']

export const PERM_LABELS = {
  read: 'Read',
  write: 'Write',
  social: 'Social',
  realtime: 'Realtime',
}

export function sortPerms(perms) {
  return PERM_ORDER.filter((perm) => perms.includes(perm))
}
