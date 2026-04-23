// Auto-generated Playwright test — 22/4/2026, 11:34:36 am
// Page: https://staging-07b2-interviewkickstart.wpcomstaging.com/ai-quotient-analyzer

const { test, expect } = require('@playwright/test');

const LOCATOR_MAP = {
  "step1": [
    "page.getByRole('heading', { name: 'Is Your Resume AI-Ready?\\n\\nFind Out in Just a Minute.' })",
    "page.locator('.hero-title')",
    "page.locator('.hero-content > h1:nth-child(1)')",
    "page.locator('xpath=/html/body/section/div/div/h1')"
  ],
  "step2": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div/div')"
  ],
  "step3": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[2]/div')"
  ],
  "step4": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[3]/div')"
  ],
  "step5": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[4]/div')"
  ],
  "step6": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[5]/div')"
  ],
  "step7": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[6]/div')"
  ],
  "step8": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[7]/div')"
  ],
  "step9": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[8]/div')"
  ],
  "step10": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[9]/div')"
  ],
  "step11": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[10]/div')"
  ],
  "step12": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[11]/div')"
  ],
  "step13": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[12]/div')"
  ],
  "step14": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[13]/div')"
  ],
  "step15": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[14]/div')"
  ],
  "step16": [
    "page.locator('.faq-question')",
    "page.locator('.faq-item > div:nth-child(1)')",
    "page.locator('xpath=/html/body/section[4]/div[2]/div[15]/div')"
  ]
};

test('recorded user flow', async ({ page }) => {
  await page.goto('https://staging-07b2-interviewkickstart.wpcomstaging.com/ai-quotient-analyzer', { waitUntil: 'domcontentloaded' });

  // step 1: Is Your Resume AI-Ready?  Find Out in Ju
  await expect(page.getByRole('heading', { name: 'Is Your Resume AI-Ready?\n\nFind Out in Just a Minute.' }).filter({ visible: true })).toContainText('Is Your Resume AI-Ready?\n\nFind Out in Just a Minute.',{timeout:30000});

  // step 2: What exactly does the AI Resume Analyzer
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 3: How accurate is the AI-Readiness Score?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 4: What file formats can I upload for resum
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 5: Is the resume analysis tool really free?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 6: Will my resume details remain private?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 7: Can the analyzer predict my salary after
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 8: What makes this resume analyzer differen
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 9: Who should use this AI Resume Analyzer?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 10: How quickly will I get my analysis after
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 11: Will the analyzer suggest specific AI co
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 12: Can I re-upload my resume after making i
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 13: How often should I analyze my resume?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 14: Does this analyzer guarantee an intervie
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 15: What does the personalized career roadma
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await expect(page.locator('.faq-question').filter({ visible: true }).first()).toBeVisible({timeout:30000});

  // step 16: How do you determine the skill gaps?
  await page.locator('.faq-question').filter({ visible: true }).first().click({timeout:30000});
  await page.waitForTimeout(2500);

});