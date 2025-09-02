const express = require('express');
const Airtable = require('airtable');
const nodemailer = require('nodemailer');
const cron = require('node-cron');

const app = express();
app.use(express.json());

// Configure Airtable
const base = new Airtable({
  apiKey: process.env.AIRTABLE_API_KEY
}).base('appUNIsu8KgvOlmi0'); // Growth AI base

// Configure email
const transporter = nodemailer.createTransporter({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_PASS
  }
});

// Logs storage
const logs = [];
function addLog(message, type = 'info') {
  const logEntry = { 
    timestamp: new Date().toISOString(), 
    message, 
    type 
  };
  logs.push(logEntry);
  console.log(`[${type.toUpperCase()}] ${message}`);
  // Keep only last 100 logs
  if (logs.length > 100) logs.shift();
}

// Task analysis function
async function analyzeTasksAndSendSummary() {
  try {
    addLog('Starting daily task summary analysis');
    
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const yesterdayStr = new Date(today.setDate(today.getDate() - 1)).toISOString().split('T')[0];
    
    // Fetch tasks from Airtable
    const tasks = [];
    await base('Tasks').select().eachPage((records, fetchNextPage) => {
      records.forEach(record => {
        tasks.push({
          id: record.id,
          fields: record.fields
        });
      });
      fetchNextPage();
    });
    
    addLog(`Fetched ${tasks.length} total tasks`);
    
    // Analyze tasks by team member
    const teamStats = {};
    const completedToday = [];
    
    tasks.forEach(task => {
      const fields = task.fields;
      
      // Try common field names for assignee
      const assignee = fields['Assignee'] || fields['Owner'] || fields['Team Member'] || fields['Assigned To'] || 'Unknown';
      const status = fields['Status'] || fields['Complete'] || fields['Completed'] || 'Unknown';
      const completedDate = fields['Completed Date'] || fields['Date Completed'] || fields['Finish Date'];
      const dueDate = fields['Due Date'] || fields['Deadline'];
      
      // Initialize team member stats
      if (!teamStats[assignee]) {
        teamStats[assignee] = {
          totalTasks: 0,
          completedTasks: 0,
          completedToday: 0,
          overdueTasks: 0,
          tasks: []
        };
      }
      
      teamStats[assignee].totalTasks++;
      teamStats[assignee].tasks.push({
        name: fields['Name'] || fields['Task'] || fields['Title'] || 'Unnamed Task',
        status,
        dueDate,
        completedDate
      });
      
      // Check if completed
      const isCompleted = status && (
        status.toLowerCase().includes('complete') ||
        status.toLowerCase().includes('done') ||
        status.toLowerCase() === 'finished' ||
        fields['Complete'] === true
      );
      
      if (isCompleted) {
        teamStats[assignee].completedTasks++;
        
        // Check if completed today
        if (completedDate) {
          const completedDateStr = new Date(completedDate).toISOString().split('T')[0];
          if (completedDateStr === todayStr) {
            teamStats[assignee].completedToday++;
            completedToday.push({
              assignee,
              task: fields['Name'] || fields['Task'] || 'Unnamed Task'
            });
          }
        }
      }
      
      // Check if overdue
      if (dueDate && !isCompleted) {
        const dueDateStr = new Date(dueDate).toISOString().split('T')[0];
        if (dueDateStr < todayStr) {
          teamStats[assignee].overdueTasks++;
        }
      }
    });
    
    // Calculate scores and generate summary
    let emailBody = `
# Daily Task Summary - ${todayStr}

## 📊 Team Performance Scores

`;
    
    const teamScores = [];
    Object.entries(teamStats).forEach(([member, stats]) => {
      const score = stats.totalTasks > 0 ? Math.round((stats.completedTasks / stats.totalTasks) * 100) : 0;
      teamScores.push({ member, score, stats });
      
      emailBody += `
**${member}**: ${score}% 
- Total Tasks: ${stats.totalTasks}
- Completed: ${stats.completedTasks}
- Completed Today: ${stats.completedToday}
- Overdue: ${stats.overdueTasks}
`;
    });
    
    // Sort by score
    teamScores.sort((a, b) => b.score - a.score);
    
    emailBody += `

## 🏆 Top Performers Today
${teamScores.slice(0, 3).map((item, index) => 
  `${index + 1}. ${item.member}: ${item.score}% (${item.stats.completedToday} tasks completed today)`
).join('\n')}

## ✅ Tasks Completed Today
${completedToday.length > 0 ? 
  completedToday.map(item => `- ${item.assignee}: ${item.task}`).join('\n') :
  'No tasks completed today'
}

---
*Generated automatically by your Daily Task Summary Agent*
`;
    
    // Send email summary
    const recipientEmail = process.env.SUMMARY_EMAIL || 'user@example.com';
    
    await transporter.sendMail({
      from: process.env.GMAIL_USER,
      to: recipientEmail,
      subject: `Daily Task Summary - ${todayStr}`,
      text: emailBody,
      html: emailBody.replace(/\n/g, '<br>').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/# (.*?)$/gm, '<h1>$1</h1>').replace(/## (.*?)$/gm, '<h2>$1</h2>')
    });
    
    addLog(`Daily summary sent successfully to ${recipientEmail}`, 'success');
    addLog(`Summary included ${Object.keys(teamStats).length} team members and ${completedToday.length} tasks completed today`);
    
    return {
      success: true,
      teamStats,
      completedToday: completedToday.length,
      emailSent: recipientEmail
    };
    
  } catch (error) {
    addLog(`Error in task analysis: ${error.message}`, 'error');
    throw error;
  }
}

// Schedule daily summary (6 PM every day)
cron.schedule('0 18 * * *', () => {
  addLog('Scheduled daily summary triggered');
  analyzeTasksAndSendSummary().catch(error => {
    addLog(`Scheduled summary failed: ${error.message}`, 'error');
  });
});

// API Endpoints
app.get('/', (req, res) => {
  res.json({
    name: 'Daily Task Summary Agent',
    status: 'running',
    description: 'Analyzes team tasks from Airtable and sends daily performance summaries',
    endpoints: {
      'GET /': 'This status page',
      'GET /health': 'Health check',
      'GET /logs': 'View recent logs',
      'POST /test': 'Run manual summary generation',
      'GET /preview': 'Preview current team stats without sending email'
    },
    schedule: 'Daily at 6 PM',
    lastStarted: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    airtable: process.env.AIRTABLE_API_KEY ? 'configured' : 'missing',
    gmail: process.env.GMAIL_USER ? 'configured' : 'missing',
    recipient: process.env.SUMMARY_EMAIL || 'not configured'
  });
});

app.get('/logs', (req, res) => {
  res.json({
    logs: logs.slice(-50), // Last 50 logs
    total: logs.length
  });
});

app.post('/test', async (req, res) => {
  try {
    addLog('Manual summary test initiated');
    const result = await analyzeTasksAndSendSummary();
    res.json({
      success: true,
      message: 'Summary generated and sent successfully',
      data: result
    });
  } catch (error) {
    addLog(`Manual test failed: ${error.message}`, 'error');
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

app.get('/preview', async (req, res) => {
  try {
    // Same logic as summary but without sending email
    const tasks = [];
    await base('Tasks').select().eachPage((records, fetchNextPage) => {
      records.forEach(record => {
        tasks.push({
          id: record.id,
          fields: record.fields
        });
      });
      fetchNextPage();
    });
    
    const teamStats = {};
    tasks.forEach(task => {
      const fields = task.fields;
      const assignee = fields['Assignee'] || fields['Owner'] || fields['Team Member'] || 'Unknown';
      const status = fields['Status'] || fields['Complete'] || 'Unknown';
      
      if (!teamStats[assignee]) {
        teamStats[assignee] = { totalTasks: 0, completedTasks: 0 };
      }
      
      teamStats[assignee].totalTasks++;
      
      const isCompleted = status && (
        status.toLowerCase().includes('complete') ||
        status.toLowerCase().includes('done') ||
        fields['Complete'] === true
      );
      
      if (isCompleted) {
        teamStats[assignee].completedTasks++;
      }
    });
    
    const teamScores = Object.entries(teamStats).map(([member, stats]) => ({
      member,
      score: stats.totalTasks > 0 ? Math.round((stats.completedTasks / stats.totalTasks) * 100) : 0,
      ...stats
    })).sort((a, b) => b.score - a.score);
    
    res.json({
      totalTasks: tasks.length,
      teamStats: teamScores,
      preview: 'This shows current stats without sending email'
    });
    
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  addLog(`Daily Task Summary Agent running on port ${PORT}`);
});