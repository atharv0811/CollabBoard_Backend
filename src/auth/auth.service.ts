import bcrypt from 'bcrypt';
import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { CreateUserDto } from '../users/dto/create-user.dto.js';
import { UsersService } from '../users/users.service.js';
import { LoginUserDto } from './dto/login-user.dto.js';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';

@Injectable()
export class AuthService {
  private readonly googleClient: OAuth2Client;
  private readonly googleClientId: string;

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
  ) {
    this.googleClientId =
      configService.getOrThrow<string>('GOOGLE_CLIENT_ID');

    this.googleClient = new OAuth2Client(this.googleClientId);
  }

  async registerUser(data: CreateUserDto) {
    const isUserExist = await this.usersService.findByEmail(data.email);

    if (isUserExist) {
      throw new ConflictException('User already exists');
    }

    const passwordHash = await bcrypt.hash(data.password, 10);

    return this.usersService.createUser({
      name: data.name,
      email: data.email,
      passwordHash,
    });
  }

  async loginUser(data: LoginUserDto) {
    const user = await this.usersService.findByEmailWithPasswordHash(
      data.email,
    );

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(
      data.password,
      user.passwordHash,
    );

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const token = this.jwtService.sign({ sub: user.id });

    const { passwordHash, ...safeUser } = user;

    return { token, user: safeUser };
  }

  async loginWithGoogle(idToken: string) {
    const ticket = await this.googleClient.verifyIdToken({
      idToken,
      audience: this.googleClientId,
    });

    const payload = ticket.getPayload();

    if (
      !payload ||
      !payload.sub ||
      !payload.email ||
      payload.email_verified !== true
    ) {
      throw new UnauthorizedException('Invalid Google credentials');
    }

    const googleUser = {
      providerUserId: payload.sub,
      email: payload.email.toLowerCase(),
      name: payload.name || payload.email,
      avatarUrl: payload.picture,
    };

    // 1. Check whether this Google identity already exists.
    const existingIdentity =
      await this.usersService.findByGoogleIdentity(
        googleUser.providerUserId,
      );

    let user;

    if (existingIdentity) {
      user = existingIdentity.user;
    } else {
      // 2. Do not automatically link an existing password account.
      const existingUser = await this.usersService.findByEmail(
        googleUser.email,
      );

      if (existingUser) {
        throw new ConflictException(
          'An account with this email already exists. Please log in using your existing method first.',
        );
      }

      // 3. Create the user and Google identity.
      user = await this.usersService.createGoogleUser(googleUser);
    }

    // 4. Issue the same JWT used by normal login.
    const token = this.jwtService.sign({ sub: user.id });

    return { token, user };
  }
}
