import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const NOTIFICATIONS_MAX_LIMIT = 50;
export const NOTIFICATIONS_DEFAULT_LIMIT = 20;
/** Hard ceiling on how deep the history can be paged — the list is a recent-activity feed, not an archive. */
export const NOTIFICATIONS_MAX_PAGE = 20;

export class ListNotificationsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NOTIFICATIONS_MAX_PAGE)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NOTIFICATIONS_MAX_LIMIT)
  limit?: number;

  /** `messages`: also list Hatly's broadcast messages (customer app 1.15+). Older apps omit it and get order notifications only. */
  @IsOptional()
  @IsIn(['messages'])
  include?: 'messages';
}

/** `GET /customer/notifications/unread-count?include=messages` and `POST read-all?include=messages`. */
export class IncludeMessagesQueryDto {
  @IsOptional()
  @IsIn(['messages'])
  include?: 'messages';
}
