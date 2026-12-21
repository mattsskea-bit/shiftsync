describe('Source onboarding with synthetic workspace data', () => {
  function open(auth, connected = false, destination = false, unified = false) {
    cy.request('/api/me').its('body.demo').should('equal', true);
    cy.request('/api/state').then(({ body }) => {
      cy.intercept('GET', '/api/me', {
        body: {
          authenticated: true,
          unified,
          googleConfigured: true,
          demo: false,
          connectionsConfigured: { source: true, destination: true },
          notifications: {},
        },
      });
      cy.intercept('GET', '/api/state', {
        body: {
          ...body,
          profiles: [],
          revocationPending: auth === 'reauthorisation-required',
          events: [],
          connections: [
            ...(connected ? [{ role: 'source' }] : []),
            ...(destination ? [{ role: 'destination' }] : []),
          ],
        },
      });
      cy.visit('/?auth=' + auth);
    });
  }
  it('explains unified signup and leaves declined consent under user control', () => {
    cy.viewport(320, 480);
    cy.intercept('GET', '/api/me', {
      body: { authenticated: false, unified: true, googleConfigured: true },
    });
    cy.visit('/');
    cy.contains('Use one Google account').should('be.visible');
    cy.contains('a', 'Continue with Google').should('have.attr', 'href', '/auth/login');
    cy.visit('/?auth=denied');
    cy.contains('[role=alert]', 'not granted');
    cy.contains('a', 'Continue with Google')
      .focus()
      .should('have.attr', 'href', '/auth/login?consent=retry');
  });
  for (const auth of ['signup-connected', 'login-connected'])
    it('opens the unified calendar directly after ' + auth, () => {
      open(auth, true, false, true);
      cy.contains('Create your first sync profile').should('be.visible');
      cy.get('dialog').should('not.exist');
      cy.contains('button', 'Settings').click();
      cy.contains('Google connections').should('not.exist');
      cy.contains('Disconnect from this workspace').should('not.exist');
      cy.contains('button', 'Revoke all ShiftSync access').click();
      cy.contains('dialog', 'signed out on all devices');
      const failed = auth === 'login-connected';
      cy.intercept('DELETE', '/api/connections/source', {
        statusCode: failed ? 502 : 200,
        body: {
          ok: !failed,
          signedOut: true,
          revocationConfirmed: !failed,
          code: failed ? 'revocation_incomplete' : undefined,
        },
      });
      cy.intercept('GET', '/api/state', { statusCode: 401 }).as('after');
      cy.contains('dialog button', 'Revoke access').click();
      cy.contains(
        failed ? '[role=alert]' : '[role=status]',
        failed ? 'could not be confirmed' : 'Google confirmed removal',
      );
      cy.get('header').should('not.exist');
      cy.get('@after.all').should('have.length', 0);
    });
  it('offers same-account recovery for expired unified access', () => {
    cy.intercept('GET', '/api/calendars', {
      statusCode: 400,
      body: { error: 'Calendar access expired. Reconnect to continue.' },
    });
    open('login-connected', true, false, true);
    cy.contains('Create your first sync profile').click();
    cy.contains('dialog [role=alert]', 'Calendar access expired');
    cy.contains('dialog a', 'Reconnect Google Calendar').should(
      'have.attr',
      'href',
      '/auth/source?account=current',
    );
  });
  it('keeps recovery explicit after failed revocation', () => {
    open('reauthorisation-required', false, false, true);
    cy.contains('a', 'Reconnect Google Calendar')
      .focus()
      .should('have.attr', 'href', '/auth/source?account=current');
    cy.contains('button', 'Settings').click();
    cy.contains('Retry removing Google access').should('be.visible');
  });
  it('explains destination access on mobile and permits retry after declined consent', () => {
    cy.viewport(320, 740);
    open('destination-denied', true);
    cy.contains('[role=alert]', 'declined destination access').should('be.visible');
    cy.contains('Connecting creates no calendar').should('be.visible');
    cy.contains('a', 'Connect destination account')
      .should('have.attr', 'href', '/auth/destination')
      .and('have.attr', 'aria-describedby', 'destination-explanation');
    cy.contains('Create work calendar').should('not.exist');
    cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.lte(320));
  });
  it('allows checking and reconnecting expired destination access without creating a calendar', () => {
    cy.intercept('POST', '/api/connections/destination/check', {
      body: { status: 'reconnect' },
    }).as('destinationCheck');
    open('destination-connected', true, true);
    cy.contains('button', 'Check destination access').click();
    cy.wait('@destinationCheck').its('request.headers.x-shiftsync').should('equal', '1');
    cy.contains('[role=status]', 'Access has expired').should('be.visible');
    cy.contains('a', 'Reconnect destination account').should(
      'have.attr',
      'href',
      '/auth/destination',
    );
    cy.contains('Create work calendar').should('not.exist');
  });
  for (const width of [1440, 320])
    it('signs out from the header at ' + width + 'px', () => {
      cy.viewport(width, 800);
      open('login-connected', true);
      cy.get('header [aria-label="Account settings"]').focus();
      cy.press(Cypress.Keyboard.Keys.TAB);
      cy.focused().should('have.attr', 'aria-label', 'Sign out');
      cy.get('header .header-signout')
        .should('be.visible')
        .and('have.css', 'outline-style', 'solid');
      cy.get('header .header-signout span').should(width === 320 ? 'not.be.visible' : 'be.visible');
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.lte(width));
      cy.intercept('POST', '/api/logout', { body: { ok: true } }).as('logout');
      cy.intercept('GET', '/api/me', { body: { authenticated: false, googleConfigured: true } });
      if (width === 320) cy.focused().click();
      else {
        // Dispatch native Enter in Chromium so the browser activates the focused button.
        cy.then(() =>
          Cypress.automation('remote:debugger:protocol', {
            command: 'Input.dispatchKeyEvent',
            params: {
              type: 'keyDown',
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              text: '\r',
            },
          }),
        );
      }
      cy.wait('@logout').its('request.headers.x-shiftsync').should('equal', '1');
      cy.location('pathname').should('equal', '/');
      cy.contains('a', 'Continue with Google').should('be.visible');
      cy.get('header').should('not.exist');
    });
  it('explains access, offers both accounts and allows skipping on mobile', () => {
    cy.viewport(320, 740);
    open('signup-connected');
    cy.contains('dialog', 'cannot change').should('be.visible');
    cy.get('dialog a').first().should('have.attr', 'href', '/auth/source?account=current');
    cy.get('dialog a').last().should('have.attr', 'href', '/auth/source');
    cy.get('dialog').then((d) => expect(d[0].scrollWidth).to.be.lte(d[0].clientWidth));
    cy.contains('button', 'Skip for now').click();
    cy.reload();
    cy.contains('button', 'Reconnect Google Calendar').should('be.visible');
    cy.get('dialog').should('not.exist');
  });
  for (const result of ['denied', 'connection-failed'])
    it('allows manual retry after ' + result, () => {
      open(result);
      cy.get('[role=alert]').should('be.visible');
      cy.get('dialog').should('not.exist');
      cy.contains('button', 'Reconnect Google Calendar').click();
      cy.get('dialog').should('be.visible');
      cy.press(Cypress.Keyboard.Keys.TAB);
      cy.focused().should('have.attr', 'href', '/auth/source?account=current');
      cy.get('dialog [aria-label="Close dialog"]').click();
      cy.get('dialog').should('not.exist');
      cy.focused().should('contain', 'Reconnect Google Calendar');
    });
  for (const result of ['source-connected', 'login-connected'])
    it('opens the calendar after ' + result + ' and offers reconnect on failure', () => {
      cy.intercept('GET', '/api/calendars', {
        statusCode: 400,
        body: { error: 'Source access expired.' },
      });
      open(result, true);
      cy.contains('h1', 'Master calendar').should('be.visible');
      cy.get('dialog').should('not.exist');
      cy.contains('button', 'Create your first sync profile').click();
      cy.contains('dialog a', 'Reconnect Google Calendar').should(
        'have.attr',
        'href',
        '/auth/source',
      );
    });
  it('offers shared calendars immediately and keeps manual entry available', () => {
    cy.intercept('GET', '/api/calendars', { body: [{ id: 'fictional', name: 'Fictional Lab' }] });
    open('source-connected', true);
    cy.contains('button', 'Create your first sync profile').click();
    cy.contains('label', 'Choose a calendar')
      .find('select')
      .select('Fictional Lab')
      .should('have.value', 'fictional');
    cy.contains('button', 'Use a calendar link instead').click();
    cy.contains('label', 'Calendar link or ID').should('be.visible');
  });
  it('offers an explicit local disconnect after shared Google access blocks revocation', () => {
    cy.intercept('DELETE', '/api/connections/source', {
      statusCode: 400,
      body: { error: 'Access is shared across workspaces.' },
    }).as('provider');
    cy.intercept('DELETE', '/api/connections/source/local', {
      body: { disconnected: true, revoked: false },
    }).as('local');
    open('login-connected', true);
    cy.contains('button', 'Settings').click();
    cy.contains('button', 'Revoke Google Calendar access').click();
    cy.contains('dialog button', 'Revoke access').click();
    cy.contains('dialog [role=alert]', 'shared across workspaces').should('be.visible');
    cy.get('@local.all').should('have.length', 0);
    cy.contains('dialog button', 'Cancel').click();
    cy.contains('button', 'Disconnect from this workspace').click();
    cy.contains('dialog', 'Google permissions and other workspaces will not change').should(
      'be.visible',
    );
    cy.contains('dialog button', 'Disconnect').click();
    cy.wait('@local').its('request.headers.x-shiftsync').should('equal', '1');
    cy.contains('[role=status]', 'Google access unchanged').should('be.visible');
    cy.get('@provider.all').should('have.length', 1);
  });
  it('keeps revocation in Privacy and data and removes source controls from Settings', () => {
    cy.intercept('DELETE', '/api/connections/source', { body: { ok: true } }).as('revoke');
    open('login-connected', true);
    cy.contains('button', 'Settings').click();
    cy.contains('h2', 'Google connections')
      .parent()
      .within(() => {
        cy.contains('Source connection').should('not.exist');
        cy.get('a[href="/auth/source"]').should('not.exist');
        cy.contains('Private appointments').should('be.visible');
        cy.contains('Destination connection').should('be.visible');
      });
    cy.contains('h2', 'Privacy and data')
      .parent()
      .contains('button', 'Revoke Google Calendar access')
      .click();
    cy.contains('dialog button', 'Cancel').click();
    cy.get('@revoke.all').should('have.length', 0);
    cy.contains('button', 'Revoke Google Calendar access').click();
    cy.contains('dialog button', 'Revoke access').click();
    cy.wait('@revoke').its('request.headers.x-shiftsync').should('equal', '1');
    cy.get('dialog').should('not.exist');
  });
});

describe('ShiftSync workspace', () => {
  beforeEach(() => {
    cy.clearCookies();
    cy.visit('/');
    cy.contains('h1', 'Master calendar').should('be.visible');
  });
  it('cancels without changes and deletes only the selected profile across reloads', () => {
    cy.request('/api/state').its('body').as('beforeDelete');
    cy.contains('button.profile', 'Work schedule').click();
    cy.contains('button', 'Delete profile').focus().click();
    cy.get('dialog').should('contain', 'Work schedule').and('contain', '5 imported assignments');
    cy.contains('dialog button', 'Cancel').click();
    cy.focused().should('contain', 'Delete profile');
    cy.get('@beforeDelete').then((before) =>
      cy.request('/api/state').its('body').should('deep.equal', before),
    );
    cy.contains('button', 'Delete profile').click();
    cy.contains('dialog button', 'Delete profile').click();
    cy.focused().should('have.text', 'Master calendar');
    cy.contains('button.profile', 'Work schedule').should('not.exist');
    cy.reload();
    cy.contains('button.profile', 'Project assignments').should('exist');
    cy.contains('button.profile', 'Work schedule').should('not.exist');
    cy.request('/api/state').then(({ body }) => {
      expect(body.events).to.have.length(6);
      expect(body.changes).to.have.length(0);
    });
  });
  it('keeps the profile visible on failure and warns about exported copies on mobile', () => {
    cy.request('/api/state').then(({ body }) => {
      body.events[0].destinationEventId = 'fictional-copy';
      cy.intercept('GET', '/api/state', { body });
    });
    cy.intercept('DELETE', '/api/profiles/p1', {
      statusCode: 409,
      body: { error: 'Please retry' },
    });
    cy.reload();
    cy.contains('button.profile', 'Work schedule').click();
    cy.viewport(320, 740);
    cy.contains('button', 'Delete profile').click();
    cy.contains('dialog', 'will remain there').should('be.visible');
    cy.get('dialog').then((d) => expect(d[0].scrollWidth).to.be.lte(d[0].clientWidth));
    cy.contains('dialog button', 'Delete profile').click();
    cy.contains('dialog [role=alert]', 'Please retry').should('be.visible');
    cy.contains('Sync profile deleted').should('not.exist');
    cy.contains('h1', 'Work schedule').should('exist');
  });
  it('imports new assignments, then reviews only changed copies', () => {
    cy.contains('button', 'New sync').click();
    cy.get('dialog').within(() => {
      cy.contains('label', 'Profile name').find('input').type('My work');
      cy.contains('label', 'Source calendar URL or ID').find('input').type('demo calendar');
      cy.contains('button', 'Continue').click();
      cy.get('#sync-identifier').type('AB');
      cy.contains('button', 'Add').click();
      cy.contains('button', 'Continue').click();
      cy.contains('button', 'Create & sync').click();
    });
    cy.contains('h1', 'My work').should('be.visible');
    cy.contains('button', 'Edit profile').click();
    cy.contains('button', 'Simulate source change').click();
    cy.contains('button', 'Review inbox').first().click();
    cy.contains('button', 'Approve change').last().click();
    cy.contains('Change approved').should('be.visible');
  });
  it('creates a personal event and opens it in agenda', () => {
    cy.contains('button', 'Add event').click();
    cy.get('dialog').within(() => {
      cy.contains('label', 'Event title').find('input').type('My appointment');
      cy.contains('button', 'Add event').click();
    });
    cy.contains('button', 'Agenda').click();
    cy.contains('button', 'My appointment').click();
    cy.get('dialog').contains('Personal event').should('be.visible');
  });
  for (const [w, h] of [
    [1440, 900],
    [820, 1180],
    [390, 844],
    [320, 740],
  ])
    it('fits ' + w + 'px without page overflow', () => {
      cy.viewport(w, h);
      cy.reload();
      cy.contains('h1', 'Master calendar').should('be.visible');
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.lte(w));
      if (w <= 680) {
        cy.contains('button', 'Agenda').should('have.attr', 'aria-pressed', 'true');
        cy.get('button[aria-label="Open navigation"]').click();
        cy.contains('button', 'New sync').click();
        cy.get('dialog').should('be.visible');
        cy.get('button[aria-label="Close dialog"]').click();
      }
    });
});
