import { describe, expect, it } from 'vitest'
import { jamCode, jamFromJson, jamLink, readInvite } from './jam'

const session = (more: object = {}) => ({
  session_id: 'abc123',
  join_session_token: 'Tok3nTok3n',
  is_session_owner: true,
  session_owner_id: 'anna',
  session_members: [
    { id: 'anna', username: 'anna', display_name: 'Anna', image_url: 'https://i.scdn.co/image/a' },
    { username: 'ben', display_name: '' },
    { id: 'cem', display_name: 'Cem', large_image_url: 'http://insecure/c' },
    { display_name: 'Nobody' }
  ],
  ...more
})

describe('jamFromJson', () => {
  it('reads the session, its link and who is in it', () => {
    expect(jamFromJson(session())).toEqual({
      id: 'abc123',
      token: 'Tok3nTok3n',
      link: 'https://open.spotify.com/socialsession/Tok3nTok3n',
      code: jamCode('Tok3nTok3n'),
      mine: true,
      members: [
        { id: 'anna', name: 'Anna', image: 'https://i.scdn.co/image/a', host: true },
        { id: 'ben', name: 'ben', image: null, host: false },
        { id: 'cem', name: 'Cem', image: null, host: false }
      ]
    })
  })

  it('knows a Jam somebody else started', () => {
    const jam = jamFromJson(session({ is_session_owner: false, session_owner_id: 'ben' }))!
    expect(jam.mine).toBe(false)
    expect(jam.members.map((m) => m.host)).toEqual([false, true, false])
  })

  it('makes nothing of an answer that is no session, or of one that has ended', () => {
    for (const answer of [null, undefined, {}, 'x', { session_id: 'a' }, { join_session_token: 'b' }, session({ active: false })]) expect(jamFromJson(answer)).toBeNull()
  })

  it('reads an answer written in camelCase the same', () => {
    const camel = {
      sessionId: 'abc123',
      joinSessionToken: 'Tok3nTok3n',
      isSessionOwner: false,
      sessionOwnerId: 'anna',
      sessionMembers: [{ id: 'anna', displayName: 'Anna', imageUrl: 'https://i.scdn.co/image/a' }]
    }
    expect(jamFromJson(camel)).toMatchObject({ id: 'abc123', token: 'Tok3nTok3n', mine: false, members: [{ id: 'anna', name: 'Anna', image: 'https://i.scdn.co/image/a', host: true }] })
  })

  it('copes with a session that names no members', () => {
    expect(jamFromJson(session({ session_members: undefined }))?.members).toEqual([])
    expect(jamFromJson(session({ session_members: 'x' }))?.members).toEqual([])
  })
})

describe('readInvite', () => {
  it('reads the token off a link, with or without what follows it', () => {
    expect(readInvite('https://open.spotify.com/socialsession/Tok3nTok3n')).toEqual({ token: 'Tok3nTok3n' })
    expect(readInvite('  https://open.spotify.com/intl-de/socialsession/Tok3nTok3n?si=abc&utm=x  ')).toEqual({ token: 'Tok3nTok3n' })
    expect(readInvite('open.spotify.com/socialsession/Tok3nTok3n')).toEqual({ token: 'Tok3nTok3n' })
    expect(readInvite('spotify:socialsession:Tok3nTok3n')).toEqual({ token: 'Tok3nTok3n' })
    expect(readInvite('Tok3nTok3n')).toEqual({ token: 'Tok3nTok3n' })
  })

  it('knows a short link for one that has to be followed', () => {
    expect(readInvite('https://spotify.link/AbCdEf123?x=1')).toEqual({ short: 'https://spotify.link/AbCdEf123' })
    expect(readInvite('spotify.app.link/xyz')).toEqual({ short: 'https://spotify.app.link/xyz' })
    expect(readInvite('https://spotify.link/')).toBeNull()
  })

  it('takes nothing else for an invitation', () => {
    for (const pasted of ['', 'hello there', 'https://open.spotify.com/playlist/abc', 'https://example.com/socialsession/Tok3nTok3n', 'https://open.spotify.com/socialsession/', 'spotify:socialsession:a b', 'https://open.spotify.com/socialsession/<script>']) {
      expect(readInvite(pasted)).toBeNull()
    }
  })

  it('builds links that read back as what they were built from', () => {
    expect(readInvite(jamLink('Tok3n_Tok-3n'))).toEqual({ token: 'Tok3n_Tok-3n' })
  })
})
