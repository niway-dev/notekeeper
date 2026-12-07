import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@notekeeper/web-ui";
import { Plus, Trash2, ChevronLeft, ChevronRight, Tag, Pencil } from "lucide-react";
import { useState } from "react";
import {
  useTodos,
  todosQueryOptions,
  useCreateTodo,
  useUpdateTodo,
  useDeleteTodo,
} from "@/hooks/use-todos";
import { useCategories, useCreateCategory, useDeleteCategory } from "@/hooks/use-categories";
import {
  useConvexTodos,
  useCreateConvexTodo,
  useUpdateConvexTodo,
  useDeleteConvexTodo,
} from "@/hooks/use-convex-todos";

const styles = stylex.create({
  page: {
    marginInline: "auto",
    maxWidth: "1152px",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space8,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: tokens.space8,
  },
  cardHeaderRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: tokens.space3,
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeDisplay,
    lineHeight: tokens.lineHeightDisplay,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  columns: {
    display: "grid",
    gap: tokens.space6,
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 480px), 1fr))",
  },
  columnTitle: {
    margin: 0,
    marginBottom: tokens.space4,
    fontSize: tokens.fontSizeTitle2,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  cardMb4: {
    marginBottom: tokens.space4,
  },
  cardMb6: {
    marginBottom: tokens.space6,
  },
  padded4: {
    padding: tokens.space4,
  },
  emptyState: {
    padding: tokens.space8,
    textAlign: "center",
  },
  skeletonList: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
    padding: tokens.space4,
  },
  addForm: {
    display: "flex",
    alignItems: "flex-end",
    gap: tokens.space3,
  },
  grow: {
    flexGrow: 1,
  },
  skeletonRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space3,
  },
  skeletonDot: {
    width: "20px",
    height: "20px",
    borderRadius: tokens.radiusControl,
  },
  skeletonLine: {
    flexGrow: 1,
    height: "20px",
    borderRadius: tokens.radiusControl,
  },
  pillSkeleton: {
    width: "64px",
    height: "24px",
    borderRadius: tokens.radiusPill,
  },
  errorText: {
    margin: 0,
    color: "var(--destructive)",
  },
  muted: {
    margin: 0,
    color: "var(--muted-foreground)",
  },
  smallMuted: {
    margin: 0,
    fontSize: tokens.fontSizeBodySm,
    color: "var(--muted-foreground)",
  },
  labelText: {
    fontSize: tokens.fontSizeBodySm,
    fontWeight: tokens.fontWeightMedium,
  },
  colCheck: {
    width: "48px",
  },
  colCategory: {
    width: "112px",
  },
  colActions: {
    width: "96px",
    textAlign: "right",
  },
  colActionsNarrow: {
    width: "80px",
    textAlign: "right",
  },
  alignRight: {
    textAlign: "right",
  },
  rowTitle: {
    color: "var(--foreground)",
  },
  rowTitleDone: {
    textDecoration: "line-through",
    color: "var(--muted-foreground)",
  },
  badgeText: {
    fontSize: "12px",
  },
  badgeGap: {
    gap: "4px",
  },
  actionsRight: {
    display: "flex",
    justifyContent: "flex-end",
    gap: tokens.space1,
  },
  pagination: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: tokens.space4,
  },
  gap2: {
    display: "flex",
    gap: tokens.space2,
  },
  rowCenter: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
  icon: {
    width: "16px",
    height: "16px",
  },
  iconLeading: {
    marginRight: tokens.space2,
  },
  iconLeadingSm: {
    marginRight: tokens.space1,
  },
  iconTrailing: {
    marginLeft: tokens.space1,
  },
  iconDanger: {
    color: "var(--destructive)",
  },
  iconMuted: {
    color: "var(--muted-foreground)",
  },
  formStack: {
    display: "grid",
    gap: tokens.space4,
  },
  fieldStack: {
    display: "grid",
    gap: tokens.space2,
  },
  fullWidth: {
    width: "100%",
  },
  selectNarrow: {
    width: "140px",
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space2,
  },
  removeButton: {
    marginLeft: tokens.space1,
    cursor: "pointer",
    ":hover": { color: "var(--destructive)" },
  },
});

const DEFAULT_PAGE_SIZE = 5;
const NO_CATEGORY = "__none__";

export const Route = createFileRoute("/_authenticated/todos/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(todosQueryOptions({ page: 1, limit: DEFAULT_PAGE_SIZE })),
  component: TodosPage,
});

function TodosPage() {
  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>Todos</h1>
      </div>

      <CategoriesSection />

      <div {...stylex.props(styles.columns)}>
        <PostgresTodosColumn />
        <ConvexTodosColumn />
      </div>
    </div>
  );
}

function PostgresTodosColumn() {
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: DEFAULT_PAGE_SIZE });
  const page = pagination.pageIndex + 1;

  const {
    data: todosResponse,
    isPending,
    isPlaceholderData,
    error,
  } = useTodos({
    page,
    limit: pagination.pageSize,
  });
  const { data: categories } = useCategories();
  const createTodo = useCreateTodo();
  const updateTodo = useUpdateTodo();
  const deleteTodo = useDeleteTodo();

  const [newTitle, setNewTitle] = useState("");
  const [newCategoryId, setNewCategoryId] = useState<string>(NO_CATEGORY);
  const [editingTodo, setEditingTodo] = useState<{
    id: string;
    title: string;
    categoryId: string | null;
  } | null>(null);

  const todos = todosResponse?.data ?? [];
  const paginationMeta = todosResponse?.meta?.pagination;
  const totalPages = paginationMeta?.totalPages ?? 1;

  const getCategoryName = (categoryId: string | null) => {
    if (!categoryId || !categories) return null;
    return categories.find((c) => c._id === categoryId)?.name ?? null;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    createTodo.mutate(
      {
        title: newTitle.trim(),
        categoryId: newCategoryId === NO_CATEGORY ? null : newCategoryId,
      },
      {
        onSuccess: () => {
          setNewTitle("");
          setNewCategoryId(NO_CATEGORY);
          toast.success("Todo created");
        },
        onError: () => {
          toast.error("Failed to create todo");
        },
      },
    );
  };

  const handleToggle = (id: string, completed: boolean) => {
    updateTodo.mutate(
      { id, completed: !completed },
      {
        onError: () => {
          toast.error("Failed to update todo");
        },
      },
    );
  };

  const handleDelete = (id: string) => {
    deleteTodo.mutate(id, {
      onSuccess: () => {
        toast.success("Todo deleted");
      },
      onError: () => {
        toast.error("Failed to delete todo");
      },
    });
  };

  const handleEditSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTodo || !editingTodo.title.trim()) return;

    updateTodo.mutate(
      {
        id: editingTodo.id,
        title: editingTodo.title.trim(),
        categoryId: editingTodo.categoryId,
      },
      {
        onSuccess: () => {
          setEditingTodo(null);
          toast.success("Todo updated");
        },
        onError: () => {
          toast.error("Failed to update todo");
        },
      },
    );
  };

  return (
    <div>
      <h2 {...stylex.props(styles.columnTitle)}>PostgreSQL Todos</h2>

      <Card {...stylex.props(styles.cardMb4)}>
        <CardContent {...stylex.props(styles.padded4)}>
          <form onSubmit={handleCreate} {...stylex.props(styles.addForm)}>
            <div {...stylex.props(styles.grow)}>
              <Input
                placeholder="What needs to be done?"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </div>
            {categories && categories.length > 0 && (
              <CategorySelect
                categories={categories}
                value={newCategoryId}
                onValueChange={(val) => setNewCategoryId(val)}
                className={stylex.props(styles.selectNarrow).className}
              />
            )}
            <Button type="submit" disabled={createTodo.isPending || !newTitle.trim()}>
              <Plus {...stylex.props(styles.icon, styles.iconLeading)} />
              Add
            </Button>
          </form>
        </CardContent>
      </Card>

      {isPending ? (
        <Card>
          <CardContent {...stylex.props(styles.skeletonList)}>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={`skeleton-${i}`} {...stylex.props(styles.skeletonRow)}>
                <Skeleton {...stylex.props(styles.skeletonDot)} />
                <Skeleton {...stylex.props(styles.skeletonLine)} />
              </div>
            ))}
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent {...stylex.props(styles.emptyState)}>
            <p {...stylex.props(styles.errorText)}>Failed to load todos</p>
          </CardContent>
        </Card>
      ) : todos.length === 0 ? (
        <Card>
          <CardContent {...stylex.props(styles.emptyState)}>
            <p {...stylex.props(styles.muted)}>No todos yet. Create one above!</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead {...stylex.props(styles.colCheck)} />
                <TableHead>Title</TableHead>
                <TableHead {...stylex.props(styles.colCategory)}>Category</TableHead>
                <TableHead {...stylex.props(styles.colActions)}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {todos.map((todo) => {
                const catName = getCategoryName(todo.categoryId);
                return (
                  <TableRow key={todo.id}>
                    <TableCell>
                      <Checkbox
                        checked={todo.completed}
                        onCheckedChange={() => handleToggle(todo.id, todo.completed)}
                      />
                    </TableCell>
                    <TableCell>
                      <span
                        {...stylex.props(styles.rowTitle, todo.completed && styles.rowTitleDone)}
                      >
                        {todo.title}
                      </span>
                    </TableCell>
                    <TableCell>
                      {catName && (
                        <Badge variant="outline" {...stylex.props(styles.badgeText)}>
                          {catName}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell {...stylex.props(styles.alignRight)}>
                      <div {...stylex.props(styles.actionsRight)}>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setEditingTodo({
                              id: todo.id,
                              title: todo.title,
                              categoryId: todo.categoryId,
                            })
                          }
                        >
                          <Pencil {...stylex.props(styles.icon)} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDelete(todo.id)}
                          disabled={deleteTodo.isPending}
                        >
                          <Trash2 {...stylex.props(styles.icon, styles.iconDanger)} />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {totalPages > 1 && (
        <div {...stylex.props(styles.pagination)}>
          <p {...stylex.props(styles.smallMuted)}>
            Page {page} of {totalPages} ({paginationMeta?.total ?? 0} total)
          </p>
          <div {...stylex.props(styles.gap2)}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagination((prev) => ({ ...prev, pageIndex: prev.pageIndex - 1 }))}
              disabled={pagination.pageIndex === 0}
            >
              <ChevronLeft {...stylex.props(styles.icon, styles.iconLeadingSm)} />
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagination((prev) => ({ ...prev, pageIndex: prev.pageIndex + 1 }))}
              disabled={page >= totalPages || isPlaceholderData}
            >
              Next
              <ChevronRight {...stylex.props(styles.icon, styles.iconTrailing)} />
            </Button>
          </div>
        </div>
      )}

      {/* Edit Todo Dialog */}
      <Dialog
        open={!!editingTodo}
        onOpenChange={(open) => {
          if (!open) setEditingTodo(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Todo</DialogTitle>
            <DialogDescription>Update the title and category.</DialogDescription>
          </DialogHeader>
          {editingTodo && (
            <form onSubmit={handleEditSave} {...stylex.props(styles.formStack)}>
              <div {...stylex.props(styles.fieldStack)}>
                <Label htmlFor="edit-title">Title</Label>
                <Input
                  id="edit-title"
                  value={editingTodo.title}
                  onChange={(e) =>
                    setEditingTodo((prev) => (prev ? { ...prev, title: e.target.value } : null))
                  }
                  autoFocus
                />
              </div>
              <div {...stylex.props(styles.fieldStack)}>
                <Label>Category</Label>
                <CategorySelect
                  categories={categories ?? []}
                  value={editingTodo.categoryId ?? NO_CATEGORY}
                  onValueChange={(val) =>
                    setEditingTodo((prev) =>
                      prev ? { ...prev, categoryId: val === NO_CATEGORY ? null : val } : null,
                    )
                  }
                  className={stylex.props(styles.fullWidth).className}
                />
              </div>
              <DialogFooter>
                <Button type="submit" disabled={updateTodo.isPending || !editingTodo.title.trim()}>
                  Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConvexTodosColumn() {
  const { data: todos, isPending, error } = useConvexTodos();
  const createTodo = useCreateConvexTodo();
  const updateTodo = useUpdateConvexTodo();
  const deleteTodo = useDeleteConvexTodo();

  const [newTitle, setNewTitle] = useState("");

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    try {
      await createTodo({ title: newTitle.trim() });
      setNewTitle("");
      toast.success("Convex todo created");
    } catch {
      toast.error("Failed to create convex todo");
    }
  };

  const handleToggle = async (id: string, completed: boolean) => {
    try {
      await updateTodo({ id: id as any, completed: !completed });
    } catch {
      toast.error("Failed to update convex todo");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteTodo({ id: id as any });
      toast.success("Convex todo deleted");
    } catch {
      toast.error("Failed to delete convex todo");
    }
  };

  return (
    <div>
      <h2 {...stylex.props(styles.columnTitle)}>Convex Todos (Real-time)</h2>

      <Card {...stylex.props(styles.cardMb4)}>
        <CardContent {...stylex.props(styles.padded4)}>
          <form onSubmit={handleCreate} {...stylex.props(styles.addForm)}>
            <div {...stylex.props(styles.grow)}>
              <Input
                placeholder="Add a real-time todo..."
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!newTitle.trim()}>
              <Plus {...stylex.props(styles.icon, styles.iconLeading)} />
              Add
            </Button>
          </form>
        </CardContent>
      </Card>

      {isPending ? (
        <Card>
          <CardContent {...stylex.props(styles.skeletonList)}>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={`skeleton-${i}`} {...stylex.props(styles.skeletonRow)}>
                <Skeleton {...stylex.props(styles.skeletonDot)} />
                <Skeleton {...stylex.props(styles.skeletonLine)} />
              </div>
            ))}
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent {...stylex.props(styles.emptyState)}>
            <p {...stylex.props(styles.errorText)}>Failed to load convex todos</p>
          </CardContent>
        </Card>
      ) : !todos || todos.length === 0 ? (
        <Card>
          <CardContent {...stylex.props(styles.emptyState)}>
            <p {...stylex.props(styles.muted)}>No convex todos yet. Create one above!</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead {...stylex.props(styles.colCheck)} />
                <TableHead>Title</TableHead>
                <TableHead {...stylex.props(styles.colActionsNarrow)}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {todos.map((todo) => (
                <TableRow key={todo._id}>
                  <TableCell>
                    <Checkbox
                      checked={todo.completed}
                      onCheckedChange={() => handleToggle(todo._id, todo.completed)}
                    />
                  </TableCell>
                  <TableCell>
                    <span {...stylex.props(styles.rowTitle, todo.completed && styles.rowTitleDone)}>
                      {todo.title}
                    </span>
                  </TableCell>
                  <TableCell {...stylex.props(styles.alignRight)}>
                    <Button variant="ghost" size="sm" onClick={() => handleDelete(todo._id)}>
                      <Trash2 {...stylex.props(styles.icon, styles.iconDanger)} />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

function CategoriesSection() {
  const { data: categories, isPending } = useCategories();
  const createCategory = useCreateCategory();
  const deleteCategory = useDeleteCategory();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<"general" | "user-personal">("general");

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    try {
      await createCategory({ name: name.trim(), type });
      setName("");
      setType("general");
      setOpen(false);
      toast.success("Category created");
    } catch {
      toast.error("Failed to create category");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteCategory({ id: id as any });
      toast.success("Category deleted");
    } catch {
      toast.error("Failed to delete category");
    }
  };

  return (
    <Card {...stylex.props(styles.cardMb6)}>
      <CardContent {...stylex.props(styles.padded4)}>
        <div {...stylex.props(styles.cardHeaderRow)}>
          <div {...stylex.props(styles.rowCenter)}>
            <Tag {...stylex.props(styles.icon, styles.iconMuted)} />
            <span {...stylex.props(styles.labelText)}>Categories</span>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="outline" size="sm" />}>
              <Plus {...stylex.props(styles.icon, styles.iconLeadingSm)} />
              Add Category
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>New Category</DialogTitle>
                <DialogDescription>Create a new category to organize your todos.</DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreate} {...stylex.props(styles.formStack)}>
                <div {...stylex.props(styles.fieldStack)}>
                  <Label htmlFor="category-name">Name</Label>
                  <Input
                    id="category-name"
                    placeholder="e.g. Work, Personal, Shopping"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                  />
                </div>
                <div {...stylex.props(styles.fieldStack)}>
                  <Label>Type</Label>
                  <Select
                    value={type}
                    onValueChange={(val) => setType(val as "general" | "user-personal")}
                  >
                    <SelectTrigger {...stylex.props(styles.fullWidth)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">General</SelectItem>
                      <SelectItem value="user-personal">Personal</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <DialogFooter>
                  <Button type="submit" disabled={!name.trim()}>
                    Create
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>

        {isPending ? (
          <div {...stylex.props(styles.gap2)}>
            <Skeleton {...stylex.props(styles.pillSkeleton)} />
            <Skeleton {...stylex.props(styles.pillSkeleton)} />
            <Skeleton {...stylex.props(styles.pillSkeleton)} />
          </div>
        ) : !categories || categories.length === 0 ? (
          <p {...stylex.props(styles.smallMuted)}>No categories yet.</p>
        ) : (
          <div {...stylex.props(styles.chips)}>
            {categories.map((cat) => (
              <Badge
                key={cat._id}
                variant={cat.type === "general" ? "default" : "secondary"}
                {...stylex.props(styles.badgeGap)}
              >
                {cat.name}
                <button
                  type="button"
                  onClick={() => handleDelete(cat._id)}
                  {...stylex.props(styles.removeButton)}
                >
                  &times;
                </button>
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface Category {
  _id: string;
  name: string;
}

function CategorySelect({
  categories,
  value,
  onValueChange,
  className,
}: {
  categories: Category[];
  value: string;
  onValueChange: (val: string) => void;
  className?: string;
}) {
  const items: Record<string, string> = { [NO_CATEGORY]: "No category" };
  for (const cat of categories) {
    items[cat._id] = cat.name;
  }

  return (
    <Select value={value} onValueChange={(val) => onValueChange(val as string)} items={items}>
      <SelectTrigger className={className}>
        <SelectValue placeholder="Category" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_CATEGORY}>No category</SelectItem>
        {categories.map((cat) => (
          <SelectItem key={cat._id} value={cat._id}>
            {cat.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
