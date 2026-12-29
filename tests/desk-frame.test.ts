import {describe,it,expect} from 'vitest';
import {deskFrameConfig,deskCookie,cookieForDesk} from '../apps/server/desk-frame';
describe('workspace iframe policy',()=>{
  const origin = 'https://know.example';
  const headers = {'x-dooknow-workspace':'1','sec-fetch-site':'same-origin',origin};
  const req = {method:'POST',url:'/api/auth/sign-in/username',headers};
  it('uses opt-in HTTPS only and rejects broad patterns',()=>{
    expect(deskFrameConfig()).toBeUndefined();
    for (const invalid of ['*','https://*.test','https://desk.test/path','http://desk.test'])
      expect(()=>deskFrameConfig(origin,invalid)).toThrow();
    expect(deskFrameConfig(origin,'https://desk.test')?.host).toBe('know.example');
  });
  it('limits cookie changes to same-origin flagged session requests',()=>{
    expect(deskCookie(req,origin)).toBe(true);
    expect(deskCookie({...req,url:'/api/auth/oauth2/token'},origin)).toBe(false);
    expect(deskCookie({...req,headers:{...headers,origin:'https://elsewhere.test'}},origin)).toBe(false);
    expect(deskCookie({...req,headers:{...headers,'sec-fetch-site':'cross-site'}},origin)).toBe(false);
    expect(deskCookie({...req,headers:{}},origin)).toBe(false);
    expect(deskCookie({...req,method:'GET',url:'/api/security/csrf'},origin)).toBe(true);
  });
  it('keeps deletion, HttpOnly and Secure, and leaves other cookies alone',()=>{
    const c='session=; Max-Age=0; HttpOnly; Secure; SameSite=Lax';
    expect(cookieForDesk(c)).toBe('session=; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned');
    expect(cookieForDesk('etc=ok; Secure')).toBe('etc=ok; Secure');
    expect(cookieForDesk(c+'; Domain=example')).toBe(c+'; Domain=example');
  });
});
