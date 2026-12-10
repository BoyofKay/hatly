import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** F-17: the URL of a photo the driver just uploaded (POST /uploads), attached to a Wasaly part before "picked up". */
export class AddPickupPhotoDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  photoUrl!: string;
}
