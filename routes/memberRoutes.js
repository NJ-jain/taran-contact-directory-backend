const express = require('express');
const router = express.Router();
const memberController = require('../controllers/memberController');
const auth = require('../middleware/auth');
// Reading the directory needs a signed-in family account or admin
const directoryAuth = require('../middleware/directoryAuth');

router.get('/search', directoryAuth, memberController.searchMembers);

router.post('/', auth, memberController.createMember);

router.get('/', directoryAuth, memberController.getAllMembers);

router.get('/:memberId', directoryAuth, memberController.getMember);

router.put('/:memberId', auth, memberController.updateMember);

router.delete('/:memberId', auth, memberController.deleteMember);

module.exports = router;
