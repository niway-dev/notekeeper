import type { ITodoRepository } from "@notekeeper/domain/repositories";
import type { CreateTodo, TodoBase } from "@notekeeper/domain/schemas";

export async function createTodo(
  repository: ITodoRepository,
  data: CreateTodo,
  userId: string,
): Promise<TodoBase> {
  return repository.create({ ...data, userId });
}
