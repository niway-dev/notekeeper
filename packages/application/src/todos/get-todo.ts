import type { ITodoRepository } from "@notekeeper/domain/repositories";
import type { TodoBase } from "@notekeeper/domain/schemas";

export async function getTodo(
  repository: ITodoRepository,
  id: string,
  userId: string,
): Promise<TodoBase | null> {
  return repository.findById(id, userId);
}
