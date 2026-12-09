-- AlterTable
ALTER TABLE "students" ADD COLUMN     "board_iti" VARCHAR(200),
ADD COLUMN     "board_pg" VARCHAR(200),
ADD COLUMN     "board_ug" VARCHAR(200),
ADD COLUMN     "iti_percentage" DECIMAL(5,2),
ADD COLUMN     "passing_year_iti" INTEGER,
ADD COLUMN     "passing_year_pg" INTEGER,
ADD COLUMN     "passing_year_ug" INTEGER,
ADD COLUMN     "pg_percentage" DECIMAL(5,2),
ADD COLUMN     "ug_percentage" DECIMAL(5,2);

