-- The colour someone gave a list or board, shown on its icon in the sidebar. Without one it gets a colour of its own from the app.
ALTER TABLE "lists" ADD COLUMN "color" TEXT;
