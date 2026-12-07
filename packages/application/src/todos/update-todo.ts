import type { ITodoRepository } from "@notekeeper/domain/repositories";
import type { UpdateTodo, TodoBase } from "@notekeeper/domain/schemas";

export async function updateTodo(
  repository: ITodoRepository,
  id: string,
  userId: string,
  data: UpdateTodo,
): Promise<TodoBase | null> {
  return repository.update(id, userId, data);
}
