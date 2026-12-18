describe('ShiftSync workspace',()=>{
 beforeEach(()=>{cy.clearCookies();cy.visit('/');cy.contains('h1','Master calendar').should('be.visible')});
 it('imports new assignments, then reviews only changed copies',()=>{
  cy.contains('button','New sync').click();
  cy.get('dialog').within(()=>{cy.contains('label','Profile name').find('input').type('My work');cy.contains('label','Source calendar URL or ID').find('input').type('demo calendar');cy.contains('button','Continue').click();cy.get('#sync-identifier').type('AB');cy.contains('button','Add').click();cy.contains('button','Continue').click();cy.contains('button','Create & sync').click()});
  cy.contains('h1','My work').should('be.visible');cy.contains('button','Edit profile').click();
  cy.contains('button','Simulate source change').click();cy.contains('button','Review inbox').first().click();cy.contains('button','Approve change').last().click();cy.contains('Change approved').should('be.visible');
 });
 it('creates a personal event and opens it in agenda',()=>{
  cy.contains('button','Add event').click();
  cy.get('dialog').within(()=>{cy.contains('label','Event title').find('input').type('My appointment');cy.contains('button','Add event').click()});
  cy.contains('button','Agenda').click();cy.contains('button','My appointment').click();cy.get('dialog').contains('Personal event').should('be.visible');
 });
 for(const [w,h] of [[1440,900],[820,1180],[390,844],[320,740]])it('fits '+w+'px without page overflow',()=>{
  cy.viewport(w,h);cy.reload();cy.contains('h1','Master calendar').should('be.visible');cy.document().then(doc=>expect(doc.documentElement.scrollWidth).to.be.lte(w));
  if(w<=680){cy.contains('button','Agenda').should('have.attr','aria-pressed','true');cy.get('button[aria-label="Open navigation"]').click();cy.contains('button','New sync').click();cy.get('dialog').should('be.visible');cy.get('button[aria-label="Close dialog"]').click()}
 });
});
