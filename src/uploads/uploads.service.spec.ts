import { Test, TestingModule } from '@nestjs/testing';
import { UploadsService } from './uploads.service.js';
import { R2Service } from './r2.service.js';

describe('UploadsService', () => {
  let service: UploadsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [UploadsService, { provide: R2Service, useValue: {} }],
    }).compile();

    service = module.get<UploadsService>(UploadsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
