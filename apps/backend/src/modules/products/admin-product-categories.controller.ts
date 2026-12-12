import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RateLimitPolicies, Throttled } from '../../common/throttling/rate-limit-policies';
import { requireUploadedFile, singleFileMultipartLimits } from './multipart-limits';
import { RequiresPermission } from '../permissions/decorators/requires-permission.decorator';
import { Permission } from '../permissions/permission.enum';
import { ProductsService } from './products.service';
import { CreateProductCategoryDto } from './dto/create-product-category.dto';
import { UpdateProductCategoryDto } from './dto/update-product-category.dto';
import { ReorderCategoriesDto } from './dto/reorder.dto';

/**
 * CONFIRMED (Phase I-A, Chunk 2): Admin-only — no Vendor/Vendor Staff
 * catalog-write access exists or is added here (the open RBAC
 * decision from the Design Review stays open). Distinct route family
 * from the existing public `vendor-branches/:branchId/categories`
 * read endpoint (ProductsController) — no collision, no duplicate
 * read endpoint created.
 */
@ApiTags('admin-product-categories')
@Controller('admin/product-categories')
export class AdminProductCategoriesController {
  constructor(private readonly productsService: ProductsService) {}

  @Post()
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async create(@Body() dto: CreateProductCategoryDto) {
    const category = await this.productsService.adminCreateCategory(dto);
    return { data: category };
  }

  /** Drag to sort (owner request 2026-12-01): the complete new order of one branch's categories. */
  @Post('reorder')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async reorder(@Body() dto: ReorderCategoriesDto) {
    return { data: await this.productsService.adminReorderCategories(dto.vendorBranchId, dto.ids) };
  }

  @Get()
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async list(@Query('vendorBranchId') vendorBranchId?: string) {
    const categories = await this.productsService.adminListCategories(vendorBranchId);
    return { data: categories };
  }

  @Get(':id')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async getOne(@Param('id') id: string) {
    const category = await this.productsService.adminGetCategory(id);
    return { data: category };
  }

  @Patch(':id')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async update(@Param('id') id: string, @Body() dto: UpdateProductCategoryDto) {
    const category = await this.productsService.adminUpdateCategory(id, dto);
    return { data: category };
  }

  /** PD-036: the category tile's picture — `multipart/form-data`, one file in `image` (JPEG/PNG/WebP, up to 5 MB), like a store logo. */
  @Post(':id/image')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  @Throttled(RateLimitPolicies.productImageUpload)
  @UseInterceptors(FileInterceptor('image', { limits: singleFileMultipartLimits(5 * 1024 * 1024) }))
  async uploadImage(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return { data: await this.productsService.adminUploadCategoryImage(id, requireUploadedFile(file, 'image'), user.id) };
  }

  /** PD-036: remove the picture; the tile shows the category's first product photo again. */
  @Delete(':id/image')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  @Throttled(RateLimitPolicies.productImageUpload)
  async removeImage(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.productsService.adminRemoveCategoryImage(id) };
  }

  @Patch(':id/activate')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async activate(@Param('id') id: string) {
    const category = await this.productsService.adminActivateCategory(id);
    return { data: category };
  }

  @Patch(':id/deactivate')
  @RequiresPermission(Permission.MANAGE_CATALOG)
  async deactivate(@Param('id') id: string) {
    const category = await this.productsService.adminDeactivateCategory(id);
    return { data: category };
  }
}
