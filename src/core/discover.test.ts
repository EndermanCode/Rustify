import { describe, expect, it } from 'vitest'
import { mergeTraces, socialTraces } from './discover'

const HASH = 'a'.repeat(64)

describe('socialTraces', () => {
  it('finds operations that sound like messages or friends, and leaves the others', () => {
    const script = `x("fetchConversations","query","${HASH}"),x("sendMessage","mutation","${HASH}"),x("getAlbum","query","${HASH}")`
    expect(socialTraces(script).operations).toEqual(['fetchConversations (query)', 'sendMessage (mutation)'])
  })

  it('finds service paths, in any kind of quotes', () => {
    const script = 'a="/messaging/v1/inbox";b=`${host}/presence-view/v1/buddylist`;c=\'https://spclient.wg.spotify.com/user-profile-view/v3/profile\''
    expect(socialTraces(script).paths).toEqual(['/messaging/v1/inbox', '${host}/presence-view/v1/buddylist', 'https://spclient.wg.spotify.com/user-profile-view/v3/profile'])
  })

  it('ignores what merely contains the word', () => {
    const script = 'window.postMessage("hi");e="errorMessage";f="/img/chat-icon.svg";g="some message with / in it"'
    expect(socialTraces(script)).toEqual({ operations: [], paths: [] })
  })
})

describe('mergeTraces', () => {
  it('lists everything once, in order', () => {
    const merged = mergeTraces([
      { operations: ['b (query)'], paths: ['/chat/v1'] },
      { operations: ['a (query)', 'b (query)'], paths: [] }
    ])
    expect(merged).toEqual({ operations: ['a (query)', 'b (query)'], paths: ['/chat/v1'] })
  })
})
