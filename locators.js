// Auto-generated locators — 4/15/2026, 11:59:54 PM
// Page: https://staging-07b2-interviewkickstart.wpcomstaging.com/ai-salary-analyzer

module.exports = {
  // step 1: Connect with FAANG Expert
  step1: (page) => page.getByRole('link', { name: 'Connect with FAANG Expert' }),

  // step 2: Enter your name
  step2: (page) => page.locator('.fr_name_fl'),

  // step 3: Enter your email
  step3: (page) => page.locator('.fr_email_fl'),

  // step 4: Enter your phone number
  step4: (page) => page.locator('[data-intl-tel-input-id="3"]'),

  // step 5: Turbocharge your career
  step5: (page) => page.getByText('Turbocharge your career', { exact: true }),

  // step 6: Proceed
  step6: (page) => page.locator('.step_btn_1'),

  // step 7: Choose a slot

Time Zone: Asia/Kolkata


  step7: (page) => page.locator('.v2_from_salary_wrapper'),

  // step 8: 17
  step8: (page) => page.locator('xpath=/html/body/div[6]/div/div/div/div[2]/div[2]/div/div/div[2]/div[2]/div[2]/div/div/label[2]/div/div[2]'),

  // step 9: input
  step9: (page) => page.locator('xpath=/html/body/div[6]/div/div/div/div[2]/div[2]/div/div/div[2]/div[2]/div[2]/div/div/label[2]/input'),

  // step 10: Next
  step10: (page) => page.locator('.step_btn_2'),

  // step 11: 12PM-5PM
  step11: (page) => page.getByText('12PM-5PM', { exact: true }),

  // step 12: input
  step12: (page) => page.locator('xpath=/html/body/div[6]/div/div/div/div[2]/div[2]/div/div/div[2]/div[3]/div/label/span/div/label[2]/input'),

  // step 13: 3-4
  step13: (page) => page.locator('span:has-text("3-4")'),

  // step 14: input
  step14: (page) => page.locator('xpath=/html/body/div[6]/div/div/div/div[2]/div[2]/div/div/div[2]/div[3]/div/label[2]/div/label[2]/input'),

  // step 15: Select option
Back-end
Cloud Engineer
Cy
  step15: (page) => page.locator('.gql_domain_select'),

  // step 16: Select option
Back-end
Cloud Engineer
Cy
  step16: (page) => page.locator('.gql_domain_select'),

  // step 17: Finish
  step17: (page) => page.locator('.step_btn_3'),

  // step 18: Check out our programs and courses
  step18: (page) => page.locator('xpath=/html/body/div[6]/div/div/div/div[5]/div[4]/div/div/div/div/a/span/span[2]'),

};