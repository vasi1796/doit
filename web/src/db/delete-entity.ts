import { db } from './database'

// Called inside the enclosing local write or event replay transaction.
export async function removeList(id: string) {
  await db.tasks.where('list_id').equals(id).modify({ list_id: undefined })
  await db.lists.delete(id)
}

export async function removeLabelLinks(id: string) {
  await db.taskLabels.where('labelId').equals(id).delete()
  await db.labels.delete(id)
}
