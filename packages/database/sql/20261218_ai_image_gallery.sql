-- Apply once before deploying the AI gallery. Additive; no existing data changes.
BEGIN;

-- CreateTable
CREATE TABLE "ai_images" (
    "id" TEXT NOT NULL,
    "menuId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "parentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_images_menuId_kind_createdAt_id_idx" ON "ai_images"("menuId", "kind", "createdAt", "id");

-- CreateIndex
CREATE INDEX "ai_images_parentId_idx" ON "ai_images"("parentId");

-- AddForeignKey
ALTER TABLE "ai_images" ADD CONSTRAINT "ai_images_menuId_fkey" FOREIGN KEY ("menuId") REFERENCES "menus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_images" ADD CONSTRAINT "ai_images_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ai_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
